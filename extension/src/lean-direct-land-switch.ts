/**
 * lean-direct-land-switch — the ONE reader of `PI_ENSEMBLE_LEAN_DIRECT_LAND`: whether a direct head whose
 * certificate is clean may be marked ready, reach `ci`, and merge. Off unless the value is exactly "1",
 * read at CALL time. Off, a direct run ends as a draft and hands back at `review`, as before this switch.
 */
export function leanDirectLandEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND === "1";
}
