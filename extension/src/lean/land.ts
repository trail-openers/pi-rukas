/**
 * lean/land — the merge step, which refuses every arrival.
 *
 * `machine.ts` lets exactly one edge into this state (`ci` + `green`), and only when direct landing is
 * switched on. The lean flow has no review step, so no verdict certifies a head for merge: this step
 * refuses, says why, and the run hands back with its PR still a draft. Nothing here merges.
 */
import type { Outcome } from "./state.ts";

/** The refusal every arrival at `land` gets: no review verdict licenses the merge. */
export const LAND_NO_VERDICT =
  "land refused: no separate review was done on the published head, so no verdict licenses the merge; the PR stays a draft";

/** The `land` step. Always `refused`; never throws. */
export async function landOutcome(): Promise<Outcome> {
  return { kind: "refused", reason: LAND_NO_VERDICT };
}
