/**
 * Pure helpers for the code-review lens roster: the lens roster, prompt
 * construction, report_finding parsing, precedence-based dedup, the verdict
 * rule, the severity type, and the `LensReviewSummary` shape. No `ExtensionAPI`
 * coupling — orchestration (spawning, retries, job wiring) lives in
 * lens-review.ts, and the one function that turns a finished summary into the
 * text an operator reads lives in lens-review-render.ts (#1125 split): this
 * module declares what a summary CONTAINS, the render module decides how it
 * reads. AGENTS.md §12's file-size gate is why the two are separate files, not
 * why they are separate concerns — the seam is data versus presentation.
 */

import path from "node:path";
import type { DiffRange } from "./adversarial-diff-cap.ts";
import { EXTENSION_DIR } from "./extension-dir.ts";
import { boundLensPromptDiff } from "./lens-diff-bound.ts";
import type { SuppressedFinding } from "./lens-residuals.ts";
import type { ForcedFullReason } from "./lens-review-delta-disclose.ts";
import { isReviewIncomplete } from "./lens-review-incomplete.ts";
import type { Finding, FindingSource, LensRunResult } from "./lens-review-types.ts";
import { CLAIM_SCAN, CLAIM_SCAN_PRECEDENCE, type RosterEntry } from "./lens-roster.ts";
import { SEVERITY_RUBRIC } from "./lens-severity-rubric.ts";
import type { ResolvedNotice, SetAsideNotice } from "./review-findings-file.ts";
import type { ConfirmationLapse } from "./review-findings-store-types.ts";
import { DEFAULT_REVIEW_THRESHOLD } from "./review-severity-default.ts";
import { trace } from "./trace.ts";
import type { DispatchResult, DispatchUsage } from "./types.ts";

/** The finding's severity level. Owned here (the pure leaf both the format
 * module and the lens-review module use), so the `lens-review-format.ts →
 * lens-review.ts` import no longer carries it (#980 — the cycle was left
 * type-only but the split that broke it is real now). */
export type Severity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";

/**
 * The one description line a finding renders with (#1130): never empty.
 *
 * A carried row is re-reported to the operator VERBATIM from the stored row, so
 * a row whose lens never filled `description` printed a blank line under its own
 * heading — the #1130 round-3 report that showed five open findings with nothing
 * to read. Rows recorded from now on store the prose; this is the fallback for a
 * row that has none, and it invents no claim: it names the evidence that does
 * exist (the file, the line and the row) and says the description was never
 * recorded.
 */
export function findingDescription(f: Finding): string {
  const text = f.description?.trim();
  if (text) return text;
  return `(no description was recorded for this finding — row ${f.path}:${f.line ?? "?"})`;
}

/**
 * The skills dir for the lens review: the repo's `skill/` tree, which the pi
 * package loads from the same place. Moved here from lens-review.ts for the
 * 500-line gate (AGENTS.md §12).
 */
export function piSkillsDir(): string {
  return process.env.PI_ENSEMBLE_SKILLS_DIR ?? path.join(EXTENSION_DIR, "..", "skill");
}

/** The lens review's summary. Moved here from lens-review.ts for the 500-line gate. */
export interface LensReviewSummary {
  verdict: Verdict;
  totalFindings: number;
  bySeverity: Record<Severity, number>;
  lenses: LensRunResult[];
  /** Reviewer ref-mutation attempts, kept separate from the review verdict. */
  gateIntegrityEvents?: DispatchResult["gateIntegrityEvents"];
  /** Reviews whose own commands reported temp-space or memory exhaustion. */
  resourceExhaustedReviews?: number;
  /** #543 — a dispatch-cap kill (loop / token-budget) hit one of the lens
   * children; the driver emits the fixed-literal cap-hit from this. */
  capKill?: DispatchResult["killCause"];
  /** #543 — the structured trigger evidence for the cap kill, carried
   * from the killed lens's DispatchResult so the driver can persist it
   * on `pipelineState.capEvidence` (F4(j)). */
  capKillEvidence?: NonNullable<DispatchResult["loopEvidence"]> | { budget: number; used: number };
  /** Deduplicated, precedence-ordered list. */
  findings: Finding[];
  /**
   * #534 — raw sum of `usage` across all six lenses, summed as-is with no
   * per-lens dedup (matching the retry-double-count-is-accepted rule the
   * rest of the driver uses). Undefined when every lens was blocked, so
   * the emission site can distinguish "the review spent nothing" from
   * "the review spent zero tokens".
   */
  usage?: DispatchUsage;
  /**
   * #973 — a residual-findings disclosure note, set when the run's verdict is
   * ISSUES_FOUND and the post of the disclosure to the PR/MR failed (fail
   * closed — the merge guard then refuses until the disclosure is posted).
   * Empty/undefined on success; the tool appends it to the summary text.
   */
  note?: string;
  /**
   * Set when no branch-keyed ledger row can come from this review (no branch
   * resolved, and its round key is `detached:<sha>` or absent), so the merge
   * guard will never see it. The tool reports such a review as failed.
   */
  unrecorded?: boolean;
  /**
   * #973 — this review ran against a delta (`git diff <since>..<head>`) rather
   * than the full branch diff. `auto` marks the automatic delta base (design
   * decision 6 — `since` defaulted to the latest lens ledger entry's `headSha`)
   * as distinct from an operator-supplied `since`. The findings it produced are
   * findings on the DELTA; a later full review still owns the rest of the branch.
   */
  deltaReview?: { since: string; head: string; auto?: boolean; fallback?: string };
  /**
   * The full commit SHA this round reviewed — the same `headSha` its ledger row
   * records. Absent when the round reviewed no commit (blocked, no review,
   * incomplete) or the head could not be resolved: an absent head is never a
   * reviewed one.
   */
  reviewedHead?: string;
  /**
   * #1832 — this review ran FULL although an automatic delta was available,
   * because an open CRITICAL row is pending (`open-critical`) or the findings
   * store could not be read (`findings-unreadable`, with `detail` saying why the
   * read failed). A CRITICAL row retires only on a complete full review, so the
   * delta stands down.
   *
   * #1832 round 1 — its OWN field, not a member of `deltaReview`. A forced full
   * review HAS no delta, and the first cut rode the reason on `deltaReview` with
   * empty `since`/`head`: every other reader of that field slices them as refs
   * and would render `since ` of nothing, so the marker was only ever readable by
   * the one arm of one renderer that tested for the emptiness.
   */
  forcedFull?: ForcedFullReason;
  /**
   * #973 — the no-review outcome (decision 4): the delta was empty (nothing
   * changed since the last recorded lens run), so no review ran at all. The
   * verdict is kept as APPROVED (the Verdict union is unchanged — it is not a
   * review outcome) but every consumer MUST branch on this flag: this is NOT
   * an approval. `renderSummary` renders "NO REVIEW — …" (never "APPROVED"),
   * the tool result's `ok`/text says so, and the /work driver's
   * `applyLensVerdict` must not append a `lens-approved` event for it.
   */
  noReview?: boolean;
  /**
   * #1176 "carried" no-review outcome: the delta was empty and the branch's
   * patch-id was unchanged, so the recorded verdict (`verdict`, `round`) was
   * carried onto the head. `renderSummary` says so; it is still `noReview`.
   */
  carriedFrom?: { sha: string; verdict: Verdict; round: number };
  /**
   * #1105 — findings the round dropped as already known: `suppressed-unchanged`
   * (a delta round, cited code untouched) or `suppressed-accepted` (an operator
   * accepted it). They are not in `findings` and do not decide the verdict; the
   * residual disclosure lists them with their row ids and reasons.
   */
  suppressed?: SuppressedFinding[];
  /**
   * #1105 "findings memory unavailable: <reason>" — the round could not be
   * recorded (fail open: every finding is reported). Shown in the summary and
   * the residual comment.
   */
  memoryNote?: string;
  /** #1125 — rows this round resolved because their cited code is gone, with the reason. */
  resolved?: ResolvedNotice[];
  /**
   * #1125 — rows this round set aside: a malformed row, or an operator acceptance
   * that lapsed because its cited code changed. Either way a suppression is gone,
   * so the summary and the residual disclosure name the row rather than leaving
   * its return to look like a new finding.
   */
  setAside?: SetAsideNotice[];
  /**
   * #1934 AC4 — rows whose INDEPENDENT confirmation lapsed this round: retired
   * by a confirmation that no longer binds to the commit under review, so the
   * row is open again while its cited code is unchanged. A disclosure that the
   * operator must see — without it a row that stopped being retired returns with
   * no account of the retirement it lost. Rendered by
   * `confirmationLapseSection` in the summary and the residual disclosure.
   */
  lapsed?: ConfirmationLapse[];
  /** #1140 (#1125, at LINE level) — reported findings whose cited code is outside
   * the PR's changed lines: listed under the advisory heading, never counted
   * toward the verdict, `bySeverity` or the ledger's `hasCritical`. */
  advisory?: Finding[];
}

/**
 * The overall verdict of a lens review. #966 — the type lives with
 * `computeVerdict` below; lens-review.ts re-exports it for existing consumers.
 *
 * `APPROVED` — only sub-threshold (or no) findings AND all lenses completed
 * with evidence. `ISSUES_FOUND` — a finding at or above the threshold.
 * `CRITICAL_ISSUES_FOUND` — any CRITICAL finding; it blocks regardless of the
 * threshold. `REVIEW_INCOMPLETE` — at least one lens failed all retry attempts,
 * was ended at its run bound (#1564), or was aborted without evidence: the review is incomplete and the user/PM
 * must decide whether to retry the whole pass, override, or halt — never
 * silently downgrade a six-pass review to a five-pass one (#3).
 *
 * #1127 — `ROUND_CAP_REACHED` and `REVIEW_INCOMPLETE_STREAK` are produced only
 * by the tool-side round budget (lens-round-cap.ts): no lens ran, nothing was
 * recorded. The streak refusal is distinct so an operator can tell a stalled
 * infrastructure outage from a spent round budget.
 */
export type Verdict =
  | "APPROVED"
  | "ISSUES_FOUND"
  | "CRITICAL_ISSUES_FOUND"
  | "REVIEW_INCOMPLETE"
  | "ROUND_CAP_REACHED"
  | "REVIEW_INCOMPLETE_STREAK";

export const LENS_PREFIX = "code-review-";

/** Characters that end a markdown code fence or an angle-bracket tag, and so
 * end the skill path's backticks and start being prompt text instead of a
 * path. `lensPromptFor` omits its read instruction rather than interpolating
 * a path carrying any of them (see the call site). */
const UNSAFE_PATH_CHARS = /[\n`<>]/;

/** True when `skillPath` is safe to interpolate into the lens prompt.
 *
 * Module-private: the ONLY decision this guards is `lensPromptFor`'s own
 * interpolation, and an exported predicate invites a caller to reuse it as
 * though "safe to interpolate" meant "safe to open" — it does not.
 */
function isPromptSafePath(skillPath: string): boolean {
  return !UNSAFE_PATH_CHARS.test(skillPath);
}

export function lensPromptFor(
  lens: RosterEntry,
  diff: string,
  context: string,
  evidence?: string,
  roster: RosterEntry[] = [],
  prior = "",
  skillPath?: string,
  skillBody?: string,
  /** The ref range `diff` was computed from, when the review computed it. The
   * bounded prompt mints its reread command from these two refs rather than from
   * a pre-built string, so the command can be refused for a ref carrying bytes
   * that would escape the fence (see `adversarial-diff-cap.ts`). */
  range?: DiffRange,
  /** The delta arm's full-branch orientation block, which shares the prompt's
   * ONE budget with the diff rather than riding on top of it (#2261). */
  fullContext?: string,
): string {
  // #2261 — the diff is the largest thing in this prompt and the only thing in
  // it that grows without limit with the size of the change. Inlining it whole
  // is what filled six children's context windows and had every lens die at the
  // provider with HTTP 400, reported as a bare `exit 1`. The bound returns the
  // head of the change plus prose naming every file it cut; that notice is
  // printed AFTER the closing fence, where a reviewed diff that quotes it cannot
  // impersonate it. At or under the budget the diff comes back unchanged and the
  // prompt is byte-identical to the unbounded one.
  const bounded = boundLensPromptDiff({ diff, context, fullContext, range });
  // The other-lenses list is derived from the FULL roster — every other
  // lens in the configured roster, including blocked ones (a blocked lens
  // still has a separate reviewer row, so the claim reflects what the
  // review actually runs); the lens's own name is excluded. A seventh lens
  // that is configuration, not code, appears here without a code change.
  const others = roster.filter((e) => e.name !== lens.name).map((e) => e.name.toLowerCase());
  const laneList =
    others.length > 0 ? others.join(" / ") : "the other review lenses (each has its own reviewer)";
  // #1847 — the skill body is DELIVERED here rather than advertised for the
  // child to go and fetch. Pi's `--skill` never inlined it (only the
  // `/skill:name` slash command does, which nothing calls), so the old prompt
  // told the child to open the file itself — and lens children spent 20–80 M
  // tokens per lens doing exactly that, often through codemode, where the #1827
  // re-read cap could not even see the reads. There is now nothing to read: the
  // path never appears in the prompt and the child is told not to go looking.
  //
  // PR #1530 lens finding (LOW) survives as the wall it always was: a skillPath
  // carrying a newline, backtick or angle bracket is refused outright, so
  // neither the path nor a section naming it can escape its delimiter.
  const unsafe = skillPath !== undefined && skillPath !== "" && !isPromptSafePath(skillPath);
  if (unsafe) {
    // The rejected value is deliberately NOT echoed. It is untrusted text that
    // already proved it can carry fence-breaking characters, and a trace line
    // is a transport for exactly those characters — the newline it rejected
    // would split the log entry, and a path carrying a crafted `\x1b[` would
    // write terminal escapes into the operator's stderr. The shape of the
    // rejection is the actionable part; the content is not.
    trace(
      `lens prompt: skillPath rejected (contains newline, backtick, '<' or '>') — skill section omitted`,
    );
  }
  // The body arrives already wrapped in the nonce-tagged delimiter that
  // lens-skill-inline.ts built (the body's own backtick fences cannot close an
  // angle-bracket tag carrying a UUID the payload does not know). An empty or
  // absent body — a pure-function caller — omits the section, so the prompt
  // stays byte-identical to the pre-#995 output those callers compare against.
  const skillSection =
    skillBody && skillBody.trim() !== "" && !unsafe
      ? `

Your lens skill is INLINED below between the \`<lens-skill-body>\` tags. It is your assigned reviewing doctrine and it is ALREADY in your context: do not open, re-read, \`cat\` or grep any SKILL.md to obtain it, and do not report on the skill — apply it.

${skillBody.trim()}
`
      : "";
  return `You are running the **${lens.name}** review lens.${skillSection}
Scope discipline — only flag issues that belong to **${lens.name}**. Do NOT report findings that belong to other lenses (${laneList} have separate reviewers; trust them with their own lanes).

Context for this PR: ${bounded.context || "(no extra context)"}

Diff to review:
\`\`\`diff
${bounded.diff}
\`\`\`
${bounded.note ? `\n${bounded.note}\n` : ""}${evidence ? `\n${evidence}\n` : ""}${prior ? `\n${prior}\n` : ""}
## Your working directory is NOT the branch

Read the supplied content above rather than opening files. Your filesystem is checked out at the **base commit** — the state before this PR — so a file you open yourself shows the code as it was, not as this diff leaves it. Reviewing the diff against a stale file produces contradictions that do not exist. If you need a changed file in full and it is not supplied, say so in your summary instead of guessing.

The diff above is the whole change and it is ALREADY in your prompt: read each touched file at most once, and only when the fenced diff does not answer the question you are asking. Do not rebuild sandboxes or scratch trees to reproduce it — no mkdir, no cat redirect, no copy of the repo — and re-derive the diff with git or grep only to verify a specific claim you are about to file, never to rediscover what is already in front of you. Every turn spent re-deriving this diff is a turn your review does not get.

## How to report findings

For every issue you identify in your lane, call the \`report_finding\` tool ONCE with these fields:
  - severity (required): "CRITICAL" | "HIGH" | "MEDIUM" | "LOW"
  - path (required): file path relative to repo root
  - line: line number (omit for file-level findings)
  - title (required): short title (< 80 chars)
  - description: 1–3 sentence description of the issue
  - suggestion: short suggested fix
  - reproduction: for a HIGH, the \`{ "command": ..., "observed": ... }\` you ran it against — see the severity rubric below

${SEVERITY_RUBRIC}

A call missing any required field is rejected and records nothing — repeat it with every field, not only the one the error names.

Do NOT batch multiple findings into a single call — one tool call per finding. Do NOT emit findings as JSON in your prose; only the \`report_finding\` tool calls count.

If you find nothing in your lane: do not call the tool. Conclude with a one-sentence summary explaining why the diff is clean from a ${lens.name} perspective.

## Stay in the review lane

Review the diff above. Run only targeted checks — one test file, or a lint or type check of the changed files; never a whole-project suite. Do not debug a failure in code this diff did not change: file it with \`report_finding\` in one line (path + title). Do not re-run an unchanged command against an unchanged tree to see whether its result changes. Do not create, edit or revert files in the worktree. Report your findings before your time runs out; an unfinished investigation is itself a finding that states what is known. When you have decided you are done, your very next message is that report, with no further tool calls.

When you have finished all findings, write a short prose summary as your final reply.

After writing your summary, STOP — no further tool calls. Do not re-read files (your skill is inlined above — do not open it), re-run commands or re-scan the diff; the summary is your terminal output.`;
}

/**
 * Deduplicate findings by (normalised path, line, lowercased title). When
 * duplicates exist across lenses, keep the one from the highest-priority lens
 * (roster precedence ascending: the lowest declared value wins). `lens`
 * takes the roster parsed from the skills dir; lenses the roster does not
 * know (e.g. stale findings from an older pass) fall back to 99.
 */
export function dedupeFindings(input: Finding[], lens: RosterEntry[]): Finding[] {
  // Deterministic under the advisory split (#1125): `bestByKey` is a Map, so
  // without this sort the emitted order is the input order — which is the lens
  // fan-in's completion order plus the store's row order, neither of them
  // stable. The summary, the residual disclosure and every test that reads
  // "the" reported finding then depend on which of two findings that dedup into
  // one row survived. Sort first, so the SAME finding survives and is listed
  // first whatever the input order.
  const ordered = [...input].sort(sortFindings);
  const precedenceOf = new Map<FindingSource, number>();
  for (const l of lens) {
    if (l.precedence !== undefined) precedenceOf.set(l.name, l.precedence);
  }
  // CLAIM_SCAN outranks every lens on a collision. Its findings are lookups,
  // not judgments — if a lens and the scan land on the same line, the one that
  // can point at a grep result is the one worth keeping. NEGATIVE_INFINITY so
  // it outranks any declared value, whatever the skill authors renumber to.
  precedenceOf.set(CLAIM_SCAN, CLAIM_SCAN_PRECEDENCE);
  // `bestByKey` is bounded by the lens fan-in (≤6 children × finite findings
  // per pass) — at most a few hundred entries per invocation, and the whole
  // map goes out of scope when this function returns. No explicit cap needed.
  const bestByKey = new Map<string, Finding>();
  for (const f of ordered) {
    const key = `${f.path}::${f.line ?? 0}::${normaliseTitle(f.title)}`;
    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, f);
      continue;
    }
    const a = precedenceOf.get(existing.lens) ?? 99;
    const b = precedenceOf.get(f.lens) ?? 99;
    if (b < a) bestByKey.set(key, f);
  }
  return Array.from(bestByKey.values()).sort(sortFindings);
}

function normaliseTitle(t: string): string {
  return t
    .toLowerCase()
    .replace(/[.!?;,]+$/, "")
    .trim();
}

const SEVERITY_ORDER: Record<Severity, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};

/** Severity order, then path, then line — the order every findings list is reported in. */
export function sortFindings(a: Finding, b: Finding): number {
  const s = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
  if (s !== 0) return s;
  if (a.path !== b.path) return a.path.localeCompare(b.path);
  return (a.line ?? 0) - (b.line ?? 0);
}

export function bySeverityCounts(findings: Finding[]): Record<Severity, number> {
  const out: Record<Severity, number> = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const f of findings) out[f.severity]++;
  return out;
}

/**
 * Map (findings × lens completion state) to a single verdict.
 *
 * Precedence (first match wins):
 *   1. REVIEW_INCOMPLETE — at least one lens hit max retries (#3); the
 *      six-pass review degenerated to a five-or-fewer-pass review. Never
 *      silently downgrade — surface explicitly.
 *   2. CRITICAL_ISSUES_FOUND — any CRITICAL finding from any completed lens.
 *   3. ISSUES_FOUND — any finding at or above `threshold` (default
 *      `DEFAULT_REVIEW_THRESHOLD`, i.e. HIGH).
 *   4. APPROVED — only sub-threshold (or no) findings AND all lenses completed.
 *
 * CRITICAL blocks regardless of `threshold`. A project may decide that MEDIUM
 * findings are advisory; none gets to decide that a CRITICAL one is.
 *
 * lensResults is optional for backwards compat with pure-function tests
 * that only care about finding-driven verdicts. When omitted, blocked
 * lenses can't be detected and the verdict logic falls back to pre-#3
 * behaviour.
 */
export function computeVerdict(
  findings: Finding[],
  lensResults?: LensRunResult[],
  threshold: Severity = DEFAULT_REVIEW_THRESHOLD,
): Verdict {
  // A lens that returned in silence has not reviewed the diff, whatever its
  // exit code said. Six of those used to add up to APPROVED.
  // A blocked lens, or one that returned in silence, has not reviewed the diff
  // whatever its exit code said — the one rule lives in isReviewIncomplete.
  if (isReviewIncomplete(lensResults)) return "REVIEW_INCOMPLETE";
  if (findings.some((f) => f.severity === "CRITICAL")) return "CRITICAL_ISSUES_FOUND";
  // The threshold check: any finding at or above the project's bar.
  const bar = SEVERITY_RANK[threshold];
  if (findings.some((f) => SEVERITY_RANK[f.severity] <= bar)) return "ISSUES_FOUND";
  return "APPROVED";
}

/**
 * How serious a finding must be before it blocks.
 *
 * The lens decides a finding's severity — that is its judgment and this module
 * does not second-guess it. Which severity is serious *enough to stop a merge*
 * is a different question, and it belongs to the project, not to this code.
 * `AGENTS.md §1` in this repo states the bar in prose: HIGH severity and above.
 * Until the threshold was made configurable nothing read that sentence, so it
 * was decorative and a project wanting a different bar had no way to say so.
 *
 * The constant lives in `review-severity-default.ts` — a leaf, so this pure
 * module never imports the doctrine resolver (and the policy judge and child
 * spawn behind it) for one value — and is re-exported here so every consumer
 * of this leaf sees one value rather than two that can drift.
 */
export { DEFAULT_REVIEW_THRESHOLD };

/**
 * The severity order `computeVerdict` judges a round by, shared with any caller
 * that must ask "is this row at or above that bar?". A second ranking elsewhere
 * is a second rule about severity that can drift from the one that produced the
 * verdict beside it.
 */
export const SEVERITY_RANK: Record<Severity, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
};
