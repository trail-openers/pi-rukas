import path from "node:path";
import * as dispatchDeck from "./dispatch-deck.ts";
import { execp } from "./exec.ts";
import type { DirectProgressObserver } from "./lean/direct-progress.ts";
import { resolveBudgetKey } from "./lens-budget-key.ts";
import {
  type LensLedgerOutcome,
  type LensPatchIdentity,
  lensPatchIdentityOf,
} from "./lens-ledger.ts";
import { withLensModelSlot } from "./lens-model-slots.ts";
import { carriedSummary, noReviewSummary } from "./lens-review-auto-delta.ts";
import { resolveLensReviewBranch } from "./lens-review-branch-resolve.ts";
import { diffBaseOf } from "./lens-review-changed-ranges.ts";
import { runLensChild } from "./lens-review-child.ts";
import {
  type AutoDeltaInfo,
  type ForcedFullReason,
  deltaFallbackNote,
} from "./lens-review-delta-disclose.ts";
import { blockedReviewSummary, blockedRowsForRoster } from "./lens-review-diff-blocked.ts";
import { resolveReviewDiff, startPersistentBatch } from "./lens-review-diff.ts";
import { resolveReportedFindings } from "./lens-review-findings.ts";
import { finishLensReview } from "./lens-review-finish.ts";
import {
  DEFAULT_REVIEW_THRESHOLD,
  type LensReviewSummary,
  type Severity,
  computeVerdict,
  piSkillsDir,
} from "./lens-review-format.ts";
import { buildDeltaFullContext } from "./lens-review-full-context.ts";
import { resolveRoundHeadSha } from "./lens-review-head-sha.ts";
import { priorFindingsFor } from "./lens-review-memory.ts";
import { lensMerge } from "./lens-review-merge.ts";
import { installBlockRowsForRoster, skillsDirUsable } from "./lens-review-skills.ts";
import { normalExitSummary } from "./lens-review-summary.ts";
import type { Finding, LensRunResult } from "./lens-review-types.ts";
import { type RosterEntry, buildExpectedRoster } from "./lens-roster.ts";
import { makeRunId } from "./spawn.ts";
import { trace } from "./trace.ts";
/**
 * Six-pass code review — one `code-review-specialist` child per lens, each pinned
 * to its lens-specific skill. Findings are synthesised by (path, line, title)
 * dedup + precedence merging, then the worst severity maps to the verdict.
 *
 * Mirrors the Step 7 contract of the opencode `/work` command. Lens roster,
 * prompt construction, parsing and dedup live in lens-review-format.ts, the
 * operator-facing report in lens-review-render.ts; this module owns spawning,
 * retries, and the async-job/tool wiring.
 */
/** One roster entry — the shape a lens child receives per dispatch (#873). */
export type LensDef = RosterEntry;
/** Re-exported so consumers of this module name the verdict here; the
 * definition lives in lens-review-format.ts. */
export type { Verdict, Severity } from "./lens-review-format.ts";
/**
 * The lens summary type, re-exported from lens-review-format.ts: the output
 * contract of `runLensReview`, named by every consumer (work-driver-*,
 * lens-review-tool, the residual/cap-kill renderers), so it stays reachable here.
 */
export type { LensReviewSummary } from "./lens-review-format.ts";

/** Re-exported from lens-review-types.ts (#1000: the per-lens result shape moved
 * there so this file stays under the 500-line limit, comments verbatim). No
 * consumer import path changes. */
export type {
  Finding,
  FindingSource,
  LensName,
  LensRunResult,
  RawFinding,
} from "./lens-review-types.ts";
import { SRC_DIR } from "./extension-dir.ts";
export const LENS_REPORTER_PATH = path.join(SRC_DIR, "lens-reporter.ts");

/**
 * #612 — the diff parameter's description, forge-agnostic on purpose.
 * The pre-#612 text told the operator `gh pr diff <N>`, which is GitHub
 * only (on GitLab the same operation is `glab mr diff <N>`). The driver
 * assembles the diff itself and passes it in, so the instruction to the
 * operator is to fetch it ONCE (however their forge spells it) and reuse.
 * Exported so the wording is assertable offline (the tool registration is
 * the only place it lives, and no test reached it before).
 * #859 — the description text itself now appends the base+head ref-range
 * alternative (see LENS_REVIEW_DIFF_DESCRIPTION).
 */
export const LENS_REVIEW_DIFF_DESCRIPTION =
  "The full PR/MR diff to review. Fetch it once (e.g. `gh pr diff <N>` or `glab mr diff <N>`) or `git diff main...feature/...` and reuse — do NOT re-fetch per lens. For large diffs, prefer the optional base + head refs (with cwd) so the tool computes `git diff <base>...<head>` itself; when both are given, the string wins.";

/** Max attempts per lens — 1 initial + 3 retries on spawn failure or non-zero
 * exit. Matches the opencode contract. Aborted lenses (user cancel) don't
 * retry. */
const MAX_LENS_ATTEMPTS = 4;
export { MAX_LENS_ATTEMPTS };

export async function runLensReview(opts: {
  diff?: string;
  context?: string;
  cwd?: string;
  /** Original caller cwd when a wrapper bound a default for this run's reads. */
  callerCwd?: string;
  /** Parent session repository used for forge_read slug resolution. */
  sessionRepoRoot?: string;
  /** Where admission, findings memory and the ledger live when `cwd` is a scratch tree. */
  ledgerCwd?: string;
  /** #859 — base ref for the tool-computed `git diff <base>...<head>` (with head). */
  base?: string;
  /** #859 — head ref for the tool-computed diff (with base). */
  head?: string;
  signal?: AbortSignal;
  /** Durable direct-step child progress for the lens fan-out. */
  progress?: DirectProgressObserver;
  processGroup?: boolean;
  /** #1666 — a headless /work cycle's lens children run under trust. */
  workCycleTrust?: boolean;
  /** #1242 — each lens child's run bound; absent means no built-in wall. */
  childBoundMs?: number;
  /** Read the seat bound again for each lens child and retry. */
  childBoundMsAt?: () => number | undefined;
  /** #2644 — the step's armed hung-request window, whole minutes; reaches each lens child. */
  stallWindowMinutes?: number;
  /** #973 — the delta base (see resolveReviewDiff for the full contract). */
  since?: string;
  /** #973 — force a full review (the automatic delta base is not consulted; an explicit `since` still wins when given). */
  full?: boolean;
  /** Bind the ledger row to this committed head instead of `cwd`'s working tree (see `lensReviewPatchIdentity`). */
  identityHead?: string;
  /**
   * #966 — the per-lens spawner (the real `runLensChild` by default;
   * tests inject a stub so an all-fail run is drivable offline, the issue's
   * "start a lens job with stub children" acceptance criterion).
   */
  lensChildFn?: typeof import("./lens-review-child.ts").runLensChild;
  /**
   * Post-change content of files the diff touches, rendered for the prompt.
   * Supplied by the caller because only it knows the branch ref; see
   * `readFileAtBranch`.
   */
  evidence?: string;
  /** #799 — the parent pi for the inner children's slow-run watch (the PM
   * notice half; the watch site has no pi of its own). */
  pi?: import("./async-jobs-lifecycle.ts").DispatchHost;
  /** Blocking bar; defaults to `DEFAULT_REVIEW_THRESHOLD` (HIGH). */
  threshold?: Severity;
  /**
   * #912 — caller-supplied branch for the review-ledger write (the driver
   * worktrees are detached, so `git rev-parse --abbrev-ref HEAD` cannot
   * recover it). When absent the writer recovers the branch from `HEAD`
   * and skips (traces) on a detached head.
   */
  branch?: string;
  /** #973 — the PR/MR number for the residual-findings disclosure post. */
  pr?: number;
  /** #1127 — the operator bypassed the tool-side round budget; recorded on the ledger entry. */
  overrideCap?: boolean;
  /** #1127 — receives the run's ledger-write promise once the run has finished;
   * the caller holds its round reservation until it settles. */
  onLedgerWrite?: (ledgerWrite: Promise<LensLedgerOutcome>) => void;
  /** #1127 — the round-budget key the tool admitted this run under (lens-budget-key.ts);
   * keys the ledger entry when no branch resolves. */
  ledgerKey?: string;
}): Promise<LensReviewSummary> {
  // One review-tree binding; ledgerCwd only relocates state.
  const cwd = opts.cwd ?? process.cwd();
  const { callerCwd, ...reviewOpts } = opts;
  const childCwd = "callerCwd" in opts ? callerCwd : opts.cwd;
  const stateCwd = opts.ledgerCwd ?? cwd;
  const runId = makeRunId();
  const skillsDir = piSkillsDir();
  // The RESOLVED threshold (computed once; both the verdict and the ledger
  // write apply the same bar).
  const threshold = opts.threshold ?? DEFAULT_REVIEW_THRESHOLD;
  // #980 — the ONE branch resolution for this run (shared helper,
  // review-branch.ts): explicit `branch` → a branch-named `head` ref →
  // `git rev-parse --abbrev-ref HEAD`. Every exit path (all five `finish`
  // calls and the noReview early return) keys the ledger write and the
  // residual-disclosure post on THIS SAME value, and the not-recorded /
  // not-posted note is derived from the same resolution outcome. Computed
  // here — synchronously before the fan-out — so the note can never lie
  // about a fire-and-forget write's outcome.
  const { branch: branchResolved } = await resolveLensReviewBranch({ ...opts, cwd });
  // #873 — the roster is data: the INSTALLED skills dir's `code-review-*`
  // SKILL.md files (precedence in frontmatter), PLUS a blocked entry for
  // every expected lens (the BUNDLED skill/ dir) that is absent from the
  // installed dir or has a dangling skill — a lens must never silently
  // disappear from a six-pass review (five lenses + APPROVED). Blocked
  // entries (missing/duplicate precedence, unparseable SKILL.md, `name:` ≠
  // dir, skill not installed) become blocked lens results below →
  // REVIEW_INCOMPLETE; the review never runs a silently reduced or reordered
  // roster.
  const roster = buildExpectedRoster(skillsDir);
  // #859 — ref-range diffs: when `diff` is absent and base+head are present,
  // the diff is computed ONCE and fed to every lens. An error (invalid ref,
  // confirmed-empty range, cap overflow, nothing supplied) blocks the whole
  // review — a computed diff is never silently empty, never an approval
  // (same rule as #384). Blocked rows use the EXPECTED roster above.
  let delta: AutoDeltaInfo | undefined;
  /** #1832 — set when the automatic delta stood down for a full review; the
   * summary's own `forcedFull` field renders it in the `Mode:` line. */
  let forcedFull: ForcedFullReason | undefined;
  let diff = "";
  let context: string = opts.context ?? "";
  /** #2261 — the delta arm's full-branch orientation block, kept as its own
   * string so the lens prompt can count it against the SAME budget as the diff
   * (see `buildDeltaFullContext`). Empty on every non-delta arm. */
  let fullContext = "";
  // #1128 — the automatic delta reads the SAME ledger key the round cap
  // budgets under (lens-budget-key.ts). The delta is found when the head
  // commit sits on exactly one local branch (or a PR is given); a purely
  // detached head keyed `detached:<sha>` changes key on every commit, so
  // it gets a full review.
  const budgetKey = await resolveBudgetKey({
    cwd: stateCwd,
    head: opts.head,
    pr: opts.pr,
  });
  const resolved = await resolveReviewDiff({
    diff: opts.diff,
    since: opts.since,
    full: opts.full,
    base: opts.base,
    head: opts.head,
    branch: budgetKey.key ?? branchResolved,
    cwd,
  });
  if (resolved.kind === "ok") {
    diff = resolved.diff ?? "";
    forcedFull = resolved.forcedFull;
    if (resolved.delta) {
      delta = {
        since: resolved.delta.since,
        head: resolved.delta.head,
        ...(resolved.delta.auto ? { auto: true } : {}),
        ...(resolved.delta.fallback ? { fallback: resolved.delta.fallback } : {}),
      };
    }
    // #973 review — a delta review with an explicit base+head appends the
    // full base...head range as context for orientation. The block is produced
    // here and handed to the prompt builder rather than glued onto the context
    // (see `buildDeltaFullContext`): it is diff text and shares the prompt's one
    // budget with the delta.
    fullContext =
      resolved.kind === "ok" && resolved.delta && opts.base && opts.head
        ? await buildDeltaFullContext(
            cwd,
            opts.base,
            opts.head,
            resolved.delta.since,
            resolved.delta.auto === true,
          )
        : "";
    context += deltaFallbackNote(delta);
  } else {
    context = opts.context ?? "";
  }
  // #1039 — the head identity, resolved ONCE before any early return so every
  // ledger write (blocked, empty-roster, aborted, normal) carries the same
  // resolved 40-char SHA. `lens-review-head-sha.ts` owns the shape rule: a raw
  // ref must never reach the ledger, because the field is matched by string
  // equality against a PR head OID and a branch name there corrupts the
  // round-cap comparison. An unresolvable or malformed head is absent, and the
  // round-cap check fails closed on the absence — conservative by design.
  const headSha = await resolveRoundHeadSha(resolved, cwd, opts.head, execp);
  // #1934 — the one identity, shared by the ledger write and the findings record.
  const identityOf = lensPatchIdentityOf(stateCwd, opts.identityHead);
  // #1000 — the single finish path for every exit of this run: the identical
  // `finishLensReview(...)` call (threshold, cwd, the ONE resolved branch,
  // the resolved headSha, the caller's head ref, and the #973 residual-
  // disclosure `pr`) at every return site, so the ledger write and the
  // disclosure post can never drift from a copy that was missed in a
  // refactor. `hasCritical` is per-site (the blocked exits carry no
  // findings; the normal exit carries the deduped findings' bar).
  const finishWith = async (
    s: LensReviewSummary,
    hasCritical = false,
  ): Promise<LensReviewSummary> => {
    const finished = await finishLensReview(
      s,
      threshold,
      stateCwd,
      branchResolved,
      {
        hasCritical,
        headSha,
        head: opts.head,
        overrideCap: opts.overrideCap,
        ledgerKey: opts.ledgerKey,
        identity: await identityOf(),
      },
      opts.pr,
    );
    // #1127 review — the caller's round reservation is held until this write
    // settles (see lens-round-cap.ts `release`); the write is NOT awaited here.
    opts.onLedgerWrite?.(finished.ledgerWrite);
    return finished.summary;
  };
  if (resolved.kind === "blocked") {
    const blockRows = blockedRowsForRoster(roster, resolved.problem);
    const blocked = blockedReviewSummary(runId, roster, blockRows, threshold);
    // #984 — the ledger write's promise is discarded (fire-and-forget in
    // production; the await seam is for tests, not for the driver).
    return finishWith(blocked);
  }
  if (resolved.kind === "carry") {
    // #1176 — the carried entry was written AND awaited by the resolver
    // (lens-review-diff.ts emptyAutoDelta); no review runs. The round
    // reservation settles on that recorded outcome.
    opts.onLedgerWrite?.(Promise.resolve(resolved.written));
    return carriedSummary(resolved.from, resolved.head, resolved.prev, resolved.verdict);
  }
  if (resolved.kind === "noReview") {
    // #980 — the noReview path records nothing: no ledger write, no #973
    // disclosure post (see noReviewSummary).
    return noReviewSummary(resolved.since, resolved.head, resolved.reason);
  }
  // Exhaustive over ReviewDiffOutcome: a new variant must be handled above.
  if (resolved.kind !== "ok") {
    const unhandled: never = resolved;
    throw new Error(`lens review: unhandled diff outcome ${JSON.stringify(unhandled)}`);
  }
  // #966 — the empty-roster guard: a skills dir that resolves to ZERO
  // lenses (missing dir, empty dir, no `code-review-*` skill, OR an
  // unreadable bundled expected set — the #970 CI incident where the
  // review ran with no lens skills installed at all) blocks the review on
  // the single finish path below. Without this the empty-roster shape fell
  // through to a fan-out over zero lenses and `computeVerdict` saw zero
  // rows, which every rule in the precedence table passes — an empty
  // review was APPROVED, the silent-approval class #966 exists to close.
  // A roster that is non-empty but fully-blocked (every entry carries an
  // error) must NOT take this path — the fan-out below converts those
  // entries into blocked rows and `computeVerdict` sees them (the #873
  // shape). This also subsumes the dead #872 install-block branch: the
  // cases `skillsDirUsable` flags are exactly the empty-roster cases, so
  // this guard IS the single install exit now.
  if (roster.length === 0) {
    const problem =
      skillsDirUsable(skillsDir) ?? `no usable code-review-* lens skills in ${skillsDir}`;
    // #966 — one blocked row per bundled lens (the #872 install-block shape,
    // routed through `installBlockRowsForRoster` so the named-row logic
    // lives in ONE place — the #872 doctrine, preserved here via the
    // #873/#966 guard rather than a second early exit that could drift
    // back into the empty-`computeVerdict` APPROVED hole; the removed #872
    // early exit was dead code, since this guard already diverts every
    // empty-roster shape to this single finish exit). Deck
    // bookkeeping (start → bump per row → clear) happens inside
    // `blockedReviewSummary` below, so the operator sees the same
    // one-batch-row-and-bumped-per-lens shape the old `runInstallBlock`
    // produced. The LENSES-fallback for an unreadable bundled dir is
    // inside the helper (same as `blockedRowsForRoster([])`'s single-row
    // shape, but with the install message as `parseError` rather than a
    // generic "no usable" fallback).
    const blocked = blockedReviewSummary(
      runId,
      roster,
      installBlockRowsForRoster(problem),
      threshold,
    );
    return finishWith(blocked);
  }
  // #966 — an aborted signal is a user kill: every lens is recorded blocked,
  // no children are spawned, and the run proceeds to the SAME finish path as
  // a non-aborted all-fail run — verdict REVIEW_INCOMPLETE, one ledger write,
  // nothing special. Checked BEFORE `startPersistentBatch` so no deck batch
  // (and its ticker) is ever registered for a run that cannot start. The
  // in-loop signal check inside runLensChild still governs children that
  // were already spawned before an abort arrives mid-fan-out; the normal
  // fan-out path clears its batch via `clearBatchEntry(batchKey)` below.
  if (opts.signal?.aborted) {
    const blockRows = blockedRowsForRoster(roster, "aborted before start");
    return finishWith(blockedReviewSummary(runId, roster, blockRows, threshold));
  }
  // Persistent batch summary row (#139). Lets the user see "X/6 done"
  // throughout the run even as fast lenses drop out at 0s linger. Registered
  // BEFORE the per-lens entries so its seq sorts first on Pi's footer.
  const { batchKey, bumpBatch } = startPersistentBatch(runId, roster.length);
  // #1105 — the branch's open and accepted findings from earlier rounds, as a
  // fenced DATA block every lens receives (empty on a first review).
  const priorFindings = await priorFindingsFor(stateCwd, branchResolved, headSha);
  // #873 — blocked roster entries become blocked lens results (no spawn,
  // the named error as parseError) and feed REVIEW_INCOMPLETE via
  // computeVerdict; healthy entries fan out as before.
  const lensChildFn = opts.lensChildFn ?? runLensChild;
  const blocked = roster.filter((e) => e.error !== undefined);
  const healthy = roster.filter((e) => e.error === undefined);
  const results = await Promise.all(
    healthy.map((lens) =>
      withLensModelSlot(
        lens.name,
        () =>
          lensChildFn({
            lens,
            runId,
            skillsDir,
            context,
            roster,
            opts: {
              ...reviewOpts,
              // A synthesized cwd must not opt default reviews into isolation.
              cwd: childCwd,
              sessionRepoRoot: opts.sessionRepoRoot,
              diff: diff ?? "",
              reviewedHeadSha: headSha,
              priorFindings,
              // The range the lenses may re-read the cut part of their diff
              // from, and the delta arm's orientation block (#2261). Only a
              // computed range is named: a pasted diff string has no refs behind
              // it, and a prompt that told a lens to `git diff a...b -- file`
              // against refs that do not exist would send six children after a
              // command that cannot answer.
              ...(resolved.diffSource === "computed" &&
              resolved.base !== undefined &&
              resolved.head !== undefined
                ? { diffRange: { base: resolved.base, head: resolved.head } }
                : {}),
              ...(fullContext === "" ? {} : { fullContext }),
            },
            bumpBatch,
            ...(opts.pi ? { pi: opts.pi } : {}),
          }),
        opts.signal,
      ),
    ),
  );
  const blockedRows = blocked.map(
    (e): LensRunResult => ({
      lens: e.name,
      ok: false,
      ms: 0,
      startMs: Date.now(),
      findings: [],
      attempts: 0,
      blocked: true,
      parseError: e.error ?? "",
    }),
  );
  const lensResults = [...results, ...blockedRows];
  dispatchDeck.clearBatchEntry(batchKey);
  const all = lensResults.flatMap((r) => r.findings);
  // The merge (dedup by path/line/title + precedence, then the severity caps):
  // a HIGH on a test path comes down to MEDIUM, and so does a HIGH whose claimed
  // reproduction this round's lens children did not run (#2040) — before
  // anything downstream reads a severity: the verdict, the counts, the ledger's
  // `hasCritical`, and the findings-store row a later round carries from.
  // `lensMerge` also returns the round's per-child record of what ran, which
  // the findings round below threads to the store so CARRIED rows are judged by
  // these same children (lens-review-merge.ts).
  const { deduped, evidence } = lensMerge(all, roster, lensResults);
  // #1105/#1140/#1125 — the round is recorded against the findings memory (the
  // memory seam's `recordRound`, so the round's evidence and its rows come from
  // one store read), accepted rows suppress, unchanged open rows carry, a refused
  // row is disclosed as a set-aside, and any finding whose cited line is outside
  // the PR's changed lines becomes advisory. `reported` is the BLOCKING half —
  // the one list the verdict, counts and `hasCritical` read (rules and failure
  // modes: lens-review-findings.ts).
  const found = await resolveReportedFindings({
    deduped,
    lensResults,
    delta,
    cwd,
    ledgerCwd: stateCwd,
    base: opts.base ?? diffBaseOf(resolved),
    branchResolved,
    headSha,
    diff,
    identity: await identityOf(),
    // Who produced the diff above and over which range: the split trusts the text
    // only for a computed full-range review (#1125 — a pasted diff is not
    // evidence of what the PR changed).
    resolved: {
      diffSource: resolved.diffSource,
      ...(resolved.base !== undefined ? { base: resolved.base } : {}),
      ...(resolved.head !== undefined ? { head: resolved.head } : {}),
    },
  });
  const reported = found.reported;
  const verdict = computeVerdict(reported, lensResults, threshold);
  // #973 — the round-cap rule's inputs for the ledger write: `hasCritical`
  // from the BLOCKING findings (post-#1125: never an out-of-range one),
  // `headSha` from the ref the review actually covered. Both are undefined on
  // the full-review path with no head named — the write omits them and a later
  // round-cap check fails closed on the missing field.
  const hasCritical = reported.some((f) => f.severity === "CRITICAL");
  // #1039 — headSha was resolved once, before any early return, and the ledger
  // write carries it through to all paths.
  // #984 — the ledger write's promise is discarded (fire-and-forget in
  // production; the await seam is for tests, not for the driver).
  // The SAME per-child evidence the merge exit read: `reported` also holds the
  // rows carried from the findings store, which that exit never saw, so the
  // summary judges them against this round's calls too (#2040).
  return finishWith(
    normalExitSummary({
      verdict,
      reported,
      lensResults,
      found,
      delta,
      forcedFull,
    }),
    hasCritical,
  );
}
