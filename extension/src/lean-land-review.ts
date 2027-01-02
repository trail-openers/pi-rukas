/**
 * lean-land-review — the ONE rule that says whether a lean run's review licenses a merge (#2795).
 *
 * A run lands only when its newest review finished on exactly the head that would be merged and left no
 * blocking finding. Every reading is of a typed field: no reason text decides. An absence never licenses
 * a merge. A skipped review is not completed: its `review-switched-off` certificate cause remains visible,
 * and only the generic `PI_ENSEMBLE_LEAN_DIRECT_LAND=1` switch together with the separate
 * `PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP_LAND=1` opt-in and recorded operator decision may override that
 * single cause; every other cause still refuses the landing.
 *
 * `land` asks it of every visit (a resumed one included) once the project's grant is established, and
 * again right before the merge with the head the forge answered. Without the grant nothing was going to
 * merge, so that run is left exactly as it was.
 *
 * What "blocking" means is the classic route's own bar (`atOrAboveBar`). A finding the fix wave did not
 * answer, or a CRITICAL it introduced, already ended that review as an error. What is left for this rule
 * is a row at the bar that the fix itself introduced, which the step discloses and returns on.
 */
import { leanDirectLandEnabled } from "./lean-direct-land-switch.ts";
import { directLandRefusal, landableHead } from "./lean-direct-land.ts";
import type { LandDeps } from "./lean/land-deps.ts";
import type { Outcome, Step } from "./lean/state.ts";

/** Why this log's review does not license merging `head`, or `undefined` when it does. */
export function landReviewRefusal(steps: readonly Step[], head: string): string | undefined {
  if (!leanDirectLandEnabled())
    return "the head came from the direct step, and that route does not land";
  return directLandRefusal(steps, head);
}

/**
 * The refusal of a landing the review does not license. The PR was published ready, so it goes back to
 * draft first; `draft` is recorded only when the forge was read back as one, and a forge that would not
 * do it changes the sentence, never the refusal.
 */
export async function heldForReview(
  deps: Pick<LandDeps, "openPr" | "toDraft">,
  repoRoot: string,
  recorded: number | undefined,
  why: string,
): Promise<Outcome> {
  const refused = (note: string): Outcome => ({
    kind: "refused",
    reason: `land refused: ${why} — ${note}`,
  });
  try {
    const number = await deps.openPr(repoRoot, recorded);
    if (number === undefined)
      return refused("no open PR: the one this run published is closed or gone");
    await deps.toDraft(repoRoot, number);
    return { ...refused(`PR #${number} was put back to draft`), draft: true };
  } catch (err) {
    return refused(
      `the PR could not be put back to draft: ${(err as Error)?.message ?? String(err)}`,
    );
  }
}

/**
 * What the handback comment says when `land` refused: its own reason, led by the review's when no completed
 * review covers the head and the reason does not say so. A run without the grant is told both facts: each
 * needs its own action. `undefined` for every other ending.
 */
export function landHeldCause(steps: Step[], newest: Step | undefined): string | undefined {
  if (newest?.state !== "land" || newest.outcome?.kind !== "refused") return undefined;
  const head = landableHead(steps);
  const why = head === undefined ? undefined : landReviewRefusal(steps, head);
  const reason = newest.outcome.reason ?? newest.outcome.message;
  if (why === undefined) return reason;
  const { draft } = newest.outcome;
  if (draft === true || reason === undefined) return reason ?? why;
  return `${why}; ${reason}`;
}
