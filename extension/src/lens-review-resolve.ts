/**
 * lens-review-resolve — what the round stands on BEFORE any child spawns (#2943
 * split, behaviour unchanged).
 *
 * `runLensReview` resolves the diff range, the delta arm and the head identity
 * before its first dispatch, and every early exit (blocked diff, carried delta,
 * no-review) reads the same resolved object the fan-out does — two reads of the
 * range is how a ledger entry and a prompt can disagree about what was reviewed.
 * This module owns that first, deterministic half: the budget key, the range
 * resolution, the delta's disclosure note and the full-branch orientation block.
 * The fan-out, the merge and the verdict stay with the round.
 *
 * It takes the options it reads as parameters and never imports the round, so the
 * two files cannot form a cycle and the resolution stays testable on its own.
 */

import { resolveBudgetKey } from "./lens-budget-key.ts";
import { deltaFallbackNote } from "./lens-review-delta-disclose.ts";
import type { AutoDeltaInfo, ForcedFullReason } from "./lens-review-delta-disclose.ts";
import { resolveReviewDiff } from "./lens-review-diff.ts";
import { buildDeltaFullContext } from "./lens-review-full-context.ts";

/** The options the resolution reads — the fields of `runLensReview`'s argument that
 *  the pre-fan-out half touches, stated structurally so no round type is needed. */
export interface ResolveOpts {
  context?: string;
  diff?: string;
  since?: string;
  full?: boolean;
  base?: string;
  head?: string;
  pr?: number;
  cwd?: string;
}

/** Everything the round needs from the pre-fan-out half: the resolved range, and the
 *  four values the fan-out and the summary read off it. */
export interface ResolvedRound {
  resolved: Awaited<ReturnType<typeof resolveReviewDiff>>;
  delta: AutoDeltaInfo | undefined;
  forcedFull: ForcedFullReason | undefined;
  diff: string;
  context: string;
  /** #2261 — the delta arm's full-branch orientation block, kept as its own string so
   *  the lens prompt counts it against the SAME budget as the diff (see
   *  `buildDeltaFullContext`). Empty on every non-delta arm. */
  fullContext: string;
}

/** Resolve the round's range and its context, once, before any child is spawned. */
export async function resolveRound(
  opts: ResolveOpts,
  branchResolved: string | undefined,
): Promise<ResolvedRound> {
  // #1128 — the automatic delta reads the SAME ledger key the round cap budgets
  // under (lens-budget-key.ts). The delta is found when the head commit sits on
  // exactly one local branch (or a PR is given); a purely detached head keyed
  // `detached:<sha>` changes key on every commit, so it gets a full review.
  const budgetKey = await resolveBudgetKey({
    cwd: opts.cwd ?? process.cwd(),
    head: opts.head,
    pr: opts.pr,
  });
  // #859 — ref-range diffs: when `diff` is absent and base+head are present, the
  // diff is computed ONCE and fed to every lens. An error (invalid ref,
  // confirmed-empty range, cap overflow, nothing supplied) blocks the whole review
  // — a computed diff is never silently empty, never an approval (same rule as
  // #384).
  const resolved = await resolveReviewDiff({
    diff: opts.diff,
    since: opts.since,
    full: opts.full,
    base: opts.base,
    head: opts.head,
    branch: budgetKey.key ?? branchResolved,
    cwd: opts.cwd,
  });
  let delta: AutoDeltaInfo | undefined;
  /** #1832 — set when the automatic delta stood down for a full review; the
   * summary's own `forcedFull` field renders it in the `Mode:` line. */
  let forcedFull: ForcedFullReason | undefined;
  let diff = "";
  let context: string = opts.context ?? "";
  let fullContext = "";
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
    // #973 review — a delta review with an explicit base+head appends the full
    // base...head range as context for orientation. The block is produced here and
    // handed to the prompt builder rather than glued onto the context (see
    // `buildDeltaFullContext`): it is diff text and shares the prompt's one budget
    // with the delta.
    fullContext =
      resolved.kind === "ok" && resolved.delta && opts.base && opts.head
        ? await buildDeltaFullContext(
            opts.cwd,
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
  return { resolved, delta, forcedFull, diff, context, fullContext };
}
