/**
 * lean-land-review — the ONE rule that says whether a lean run's review licenses a merge (#2795).
 *
 * A run lands only when its newest review finished on exactly the head that would be merged and left no
 * blocking finding. Every reading is of a typed field: no reason text decides. An absence never licenses
 * a merge, and no environment variable is read here: lean has no switch that turns the classic route's
 * review off, so there is no "switched off" review to mistake for a completed one.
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
import { permissionRefusal } from "./lean-land-grant.ts";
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
  branch: string,
  why: string,
): Promise<Outcome> {
  const refused = (note: string): Outcome => ({
    kind: "refused",
    reason: `land refused: ${why} — ${note}`,
  });
  try {
    const number = await deps.openPr(repoRoot, branch);
    if (number === undefined) return refused(`no open PR on ${branch}`);
    await deps.toDraft(repoRoot, number);
    return { ...refused(`PR #${number} was put back to draft`), draft: true };
  } catch (err) {
    return refused(
      `the PR could not be put back to draft: ${(err as Error)?.message ?? String(err)}`,
    );
  }
}

/**
 * What the handback comment says when `land` refused a head no completed review covers, or refused for the
 * merge permission; `undefined` for every other ending. A run without the grant is told both facts: each
 * needs its own action.
 */
export function landHeldCause(steps: Step[], newest: Step | undefined): string | undefined {
  if (newest?.state !== "land" || newest.outcome?.kind !== "refused") return undefined;
  const head = landableHead(steps);
  const why = head === undefined ? undefined : landReviewRefusal(steps, head);
  if (why === undefined) return permissionRefusal(newest.outcome.reason);
  const { draft, reason } = newest.outcome;
  return draft === true ? reason : `${why}; ${reason}`;
}
