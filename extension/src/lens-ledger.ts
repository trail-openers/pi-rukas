/**
 * lens-ledger — the lens-review's review-ledger write, split from
 * lens-review.ts (AGENTS.md §12 file-size limit).
 *
 * #912. A completed lens review records a `{ branch, patchId, passed }` entry
 * so the merge guard can refuse an agent-run merge with no passing lens
 * review on file. Failure isolation: every fault is swallowed and traced —
 * the caller's summary comes back byte-identical.
 *
 * The patchId comes from `workingTreePatchId` (review-ledger.ts) — the ONE
 * shared base/patchId computation both writers use (see the header there for
 * the merge-base / working-tree semantics). The `threshold` is the
 * RESOLVED threshold the driver already computed for this review, so the
 * stored `passed` boolean is scored with exactly the same bar the verdict
 * was decided with.
 */

import { resolveReviewBranch } from "./review-branch.ts";
import { identityBase } from "./review-ledger-path.ts";
import {
  type LedgerBlockingCounts,
  type LedgerEntry,
  appendLedgerEntry,
  lensPassed,
  workingTreePatchId,
} from "./review-ledger.ts";
import { committedPatchIdentity } from "./review-patch-identity.ts";
import type { ReviewSeverity } from "./review-threshold.ts";
import { trace, traceWarn } from "./trace.ts";
import type { GateIntegrityEvent } from "./types.ts";

import { execp } from "./exec.ts";

/**
 * The branch's review identity, computed ONCE per lens review and shared by the
 * ledger write and the confirmed-fix retirement (#1934).
 *
 * Why it lives here rather than at each call site: `workingTreePatchId` is the
 * ONE construction of the id (`git merge-base`, then `git diff | git patch-id
 * --stable` against it), and a confirmation only counts when the ledger row's
 * `patchId` EQUALS the reviewed round's. If the record path and the write path
 * each computed it, they would do so at two moments with two answers, and the
 * equality the whole rule rests on would be a coin flip. So `runLensReview`
 * resolves it once and hands the same object to both.
 */
export interface LensPatchIdentity {
  patchId?: string;
  /** `workingTreePatchId`'s warning, for the writer's trace. */
  warning?: string;
  /** Why there is no `patchId`; set exactly when it is absent. */
  noPatchIdReason?: string;
  /** The diff digest the lens row stores for the #1176 carry (best-effort). */
  diffSha256?: string;
}

/**
 * The identity of a COMMITTED head: the construction the merge guard recomputes
 * (`mergeIdentity`), so the row binds to the commit that will be merged. For a
 * caller whose `cwd` is not a checkout of the reviewed work — lean's run
 * checkout sits at the base commit while the branch lives in a worktree.
 */
async function headPatchIdentity(cwd: string, head: string): Promise<LensPatchIdentity> {
  const base = await identityBase(execp, cwd);
  if (!base.ok) return { noPatchIdReason: `${base.reason} — no ledger entry written` };
  const r = await committedPatchIdentity(execp, cwd, head, `${base.remote}/${base.mainline}`, {
    digest: true,
  });
  return r.ok
    ? { patchId: r.patchId, ...(r.diffSha256 !== undefined ? { diffSha256: r.diffSha256 } : {}) }
    : { noPatchIdReason: `${r.reason} — no ledger entry written` };
}

/** Resolve the review identity once — of `cwd`'s working tree, or of the
 * committed `head` when one is named. Never throws: a failed read returns no
 * `patchId`, which both consumers read as "nothing to bind to". */
export async function lensReviewPatchIdentity(
  cwd: string,
  head?: string,
): Promise<LensPatchIdentity | undefined> {
  try {
    if (head !== undefined) return await headPatchIdentity(cwd, head);
    const computed = await workingTreePatchId(execp, cwd, { digest: true });
    return {
      ...(computed.patchId !== undefined ? { patchId: computed.patchId } : {}),
      ...(computed.warning !== undefined ? { warning: computed.warning } : {}),
      ...(computed.diffSha256 !== undefined ? { diffSha256: computed.diffSha256 } : {}),
      ...(computed.noPatchIdReason !== undefined
        ? { noPatchIdReason: computed.noPatchIdReason }
        : {}),
    };
  } catch (err) {
    trace(
      `lens-review: review identity unavailable: ${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}

/**
 * Write a lens-review entry to the review ledger. Fire-and-forget in
 * PRODUCTION: callers (runLensReview's single finish path) may discard the
 * returned promise — the internal `catch(trace)` below swallows every
 * failure, so the promise cannot reject and an un-awaited caller is safe.
 * The promise is returned (not `void`) so a test can AWAIT the write
 * deterministically without changing the production contract (#984):
 * the await seam is a separate side-channel (returned promise), not the
 * summary's return path, so the "ledger write never gates the review
 * result" rule (#912) is preserved — the summary is still resolved at the
 * same wall-clock moment as the pre-#984 `void` form.
 *
 * #973 — the entry carries the round-cap rule's inputs: `hasCritical`
 * (whether the reviewed verdict carried a CRITICAL finding) and `headSha`
 * (the commit reviewed, resolved when a caller names the branch). The
 * `round` is added by `appendLedgerEntry` (`bumpLensRound`) against the
 * file's previous contents, so the writer does not read the ledger itself —
 * `bumpLensRound` in review-ledger.ts is the only read-and-write site of
 * the counter (the writer never touches it).
 */
/**
 * What the fire-and-forget write did. `recorded: false` means the round is NOT
 * on the ledger, so the budget must not treat it as consumed by a recorded
 * entry (lens-round-cap.ts counts it as an unrecorded round). The promise
 * still never rejects.
 *
 * #1449 — `landedAtPath` is the misdirection signal, and it is deliberately NOT
 * expressed as `recorded: false`. A write redirected by an inherited
 * `PI_ENSEMBLE_REVIEW_LEDGER_FILE` genuinely succeeded — the file exists and is
 * writable — so `recorded` stays `true`, the #1127 not-recorded note never
 * fires, and the row is simply not where the #912 guard will look. A caller
 * gets FOUR distinguishable shapes, and a by-design no-write must never read as
 * a misdirection:
 *
 *   - `{ recorded: true }` — on the per-clone ledger (the normal case);
 *   - `{ recorded: true, landedAtPath }` — recorded, at a path outside the
 *     clone's own ledger (a redirect: the row exists, the guard cannot see it);
 *   - `{ recorded: false, reason }` — nothing written (no branch, no patch id,
 *     or the append itself failed — each names its own reason);
 *   - no outcome at all (`undefined`) — a by-design no-write the caller never
 *     asks about (`noReview`, carry; see lens-review.ts / lens-review-diff.ts).
 */
export type LensLedgerOutcome =
  | { recorded: true; landedAtPath?: string }
  | { recorded: false; reason: string };

export function writeLensLedgerEntry(
  verdict: string,
  threshold: string,
  cwd: string | undefined,
  branch?: string,
  hasCritical?: boolean,
  headSha?: string,
  head?: string,
  /** #988 — the branch ALREADY resolved by `runLensReview` (threaded by the
   * finish path) — the write skips its own re-resolution when present. */
  resolvedBranch?: string,
  /** #1127 — the operator passed `overrideCap: true`; recorded on the entry. */
  overrideCap?: boolean,
  /** #1537 — per-severity counts of the BLOCKING findings (see
   * `LedgerEntry.blockingCounts`). Undefined on callers that predate it.
   * NEW FIELDS GO LAST: the pre-#1537 positional order of everything above is
   * load-bearing for direct callers (tests) that pass positionally. */
  blockingCounts?: LedgerBlockingCounts,
  /**
   * #1537 — the bar `threshold` was scored at, resolved by the caller. Read
   * from the SAME value `lensPassed` derives `passed` from, so the row's
   * `blockingBar` and its `passed` boolean can never disagree. Absent (an
   * unrecognised value, or a caller that predates the field) means the row
   * records NO bar: the round-cap rule's counts arm then fails closed on it.
   * `LOW` is never a blocking bar, so it is not a bar either.
   */
  blockingBar?: ReviewSeverity,
  /**
   * #1934 — the identity `runLensReview` resolved ONCE for this review (see
   * `lensReviewPatchIdentity`). When present the write uses it instead of
   * recomputing, so the row's `patchId` is byte-identical to the one the
   * findings record compared its confirmations against. Absent = pre-#1934
   * behaviour: compute it here.
   */
  identity?: LensPatchIdentity,
  gateIntegrityEvents?: GateIntegrityEvent[],
): Promise<LensLedgerOutcome> {
  const write = async (): Promise<LensLedgerOutcome> => {
    const c = cwd ?? process.cwd();
    const integrity = gateIntegrityEvents ?? [];
    // #980 — the branch comes from the SHARED resolver (review-branch.ts:
    // explicit `branch` → branch-named `head` → rev-parse) — the same one
    // the lens review and the residual poster use — so all three key on the
    // same branch string by construction.
    // #988 — the finish path threads in `runLensReview`'s ONE resolution
    // (same args + cwd, computed before the fan-out); self-resolution is
    // the fallback for direct callers that did not resolve.
    const b = resolvedBranch ?? (await resolveReviewBranch({ branch, head, cwd: c }, execp)).branch;
    if (!b) {
      trace("lens-review: ledger write skipped — no branch (detached head, no caller branch)");
      return { recorded: false, reason: "no branch to key the ledger entry on" };
    }
    // The shared working-tree patch id (review-ledger.ts). When untracked
    // files exist the entry is still written for the tracked content, but the
    // gap is traced — see the warning's wording in workingTreePatchId.
    // #1934 — normally the identity the review already resolved; recomputed only
    // for a direct caller that did not resolve one.
    const computed = identity ?? (await workingTreePatchId(execp, c, { digest: true }));
    if (computed.warning) trace(`lens-review: ${computed.warning}`);
    if (!computed.patchId) {
      const why = computed.noPatchIdReason ?? "no patch id for the working tree";
      traceWarn(
        `lens-review: ledger write skipped for ${b} — no patch id (${why}); the round is not recorded`,
      );
      return { recorded: false, reason: why };
    }
    const entry: LedgerEntry = {
      branch: b,
      kind: "lens",
      patchId: computed.patchId,
      passed: lensPassed(verdict, threshold) && integrity.length === 0,
      at: Date.now(),
      detail: integrity.length > 0 ? `${verdict} (gate-integrity)` : verdict,
      ...(integrity.length > 0 ? { gateIntegrityEvents: integrity } : {}),
      ...(hasCritical !== undefined ? { hasCritical } : {}),
      ...(blockingCounts ? { blockingCounts } : {}),
      ...(blockingBar ? { blockingBar } : {}),
      ...(headSha ? { headSha } : {}),
      ...(overrideCap ? { overrideCap: true } : {}),
      ...(computed.diffSha256 ? { diffSha256: computed.diffSha256 } : {}),
    };
    // #1449 — the row carries where it landed, so a LATER process that reads the
    // real ledger and finds nothing can still be told a review ran elsewhere (see
    // `LedgerEntry.writtenTo`). The stamp is applied by `appendLedgerEntry` itself
    // — the one place that knows the resolved path — so a carry write gets it too
    // and no writer can forget it; it is handed back through `stamped` rather than
    // read off `entry`, which the writer does not mutate. Reading the SAME stamped
    // row the write used is what makes the outcome's `landedAtPath` and the row's
    // stamp one string from one resolution. No override set means no git call, no
    // cost.
    const stamped: { current: LedgerEntry; landedAtPath?: string } = { current: entry };
    const failure = await appendLedgerEntry(entry, execp, c, stamped);
    if (failure) return { recorded: false, reason: failure };
    return { recorded: true, landedAtPath: stamped.landedAtPath };
  };
  // The catch is load-bearing for the fire-and-forget contract: the
  // returned promise MUST resolve (never reject) so an un-awaited caller
  // cannot leak an unhandled rejection. Tests that await it can rely on
  // the same guarantee. `instanceof` rather than a cast — a thrown non-Error
  // would make `(err as Error).message` throw INSIDE the catch and reject the
  // promise every caller relies on never rejecting.
  return write().catch((err: unknown): LensLedgerOutcome => {
    const reason = err instanceof Error ? err.message : String(err);
    trace(`lens-review: ledger write failed: ${reason}`);
    return { recorded: false, reason };
  });
}

/** A memoised getter for the review identity: one computation, awaited by both consumers. */
export type LensIdentityGetter = () => Promise<LensPatchIdentity | undefined>;

/**
 * #1934 — the ONE review identity, resolved lazily and shared.
 *
 * `runLensReview`'s finish path and its findings record have two consumers of
 * this value: the ledger row it writes and the findings record that reads
 * confirmations back. Two computations could name two patches, and the
 * confirmation binding (#1934) is worthless the moment they disagree — so
 * `lensPatchIdentityOf` makes exactly one and hands it to both.
 *
 * Lazy because an early exit (blocked, noReview) must not pay for a `git diff |
 * git patch-id --stable`, and memoised because the two consumers await it twice.
 * Absent means no confirmations consulted: the pre-#1934 shape.
 */
export function lensPatchIdentityOf(cwd: string | undefined, head?: string): LensIdentityGetter {
  let identity: Promise<LensPatchIdentity | undefined> | undefined;
  return () => {
    if (identity === undefined) identity = lensReviewPatchIdentity(cwd ?? process.cwd(), head);
    return identity;
  };
}
