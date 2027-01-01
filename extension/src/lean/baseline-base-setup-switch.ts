/**
 * lean/baseline-base-setup-switch — the ONE reader of the lever that provisions the baseline
 * probe's base checkout like the run's own worktree, `.pi/worktree-setup` included. Off, the
 * probe keeps symlinked dependencies only. Only the literal `"0"` turns it off, read at CALL time.
 */

/** Whether the baseline probe's base checkout runs the project's `.pi/worktree-setup`. */
export function leanBaselineBaseSetupEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_BASELINE_BASE_SETUP !== "0";
}
