/**
 * lean/baseline-base-setup-switch — the ONE reader of the baseline probe's
 * `.pi/worktree-setup` lever. Only the literal `"0"` turns it off, read at CALL time.
 */

/** Whether the baseline probe's base checkout runs the project's setup hook. */
export function leanBaselineBaseSetupEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_BASELINE_BASE_SETUP !== "0";
}
