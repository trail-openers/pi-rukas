/**
 * lean-direct-regression-round-switch — the ONE reader of the switch that gives a red direct gate
 * one fix round.
 *
 * The direct gate (`lean-direct-verify.ts`) is red only on what the change itself broke: a tier red
 * at head and green at the base, a roster test the base passed, or a failing `command` criterion. On
 * (the shipped default), such a red buys ONE more developer round on the delivered head, while the
 * run's build purse still has a round (the re-buy rule `lean-direct-step.ts` already uses). The seat
 * is shown the gate's own words and fixes the implementation without touching an existing test. The
 * fold commits on top, the gate runs again, and the newer head is delivered. Off (`"0"`), a red
 * gate is telemetry only, the release before.
 *
 * Only the literal `"0"` turns it off. Read when the gate has answered.
 */

/** Whether a red direct gate buys one fix round. */
export function leanDirectRegressionRoundEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND !== "0";
}
