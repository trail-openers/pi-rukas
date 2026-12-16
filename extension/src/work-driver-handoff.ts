/**
 * work-driver-handoff — the bound on one handoff dispatch. A handoff that
 * cannot post within this long has failed, and the run must terminate rather
 * than hang on the forge. The stall policy and the lean step bound read the
 * same number so a dispatch is never cut while it still has its allowance.
 */

/** The bound on one handoff dispatch, overridable by the operator. */
export function handoffDispatchTimeoutMs(): number {
  const env = Number(process.env.PI_ENSEMBLE_HANDOFF_TIMEOUT_MS);
  return Number.isFinite(env) && env > 0 ? env : 8 * 60_000;
}
