/**
 * lean-direct-land-switch — the ONE reader of `PI_ENSEMBLE_LEAN_DIRECT_LAND`: whether a published direct
 * head goes on to `ci`. Off unless the value is exactly "1", read at CALL time. Off, a direct run ends as a
 * draft and hands back at `publish`. On, it reaches `ci`, and `land` refuses the merge, because no review
 * verdict certifies a head (`lean/land.ts`).
 */
export function leanDirectLandEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND === "1";
}
