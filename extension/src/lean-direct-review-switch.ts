/**
 * lean-direct-review-switch — the ONE reader of the switch that lets `review` judge a delivered
 * direct head.
 *
 * A direct head is delivered before any frozen test exists, so the run holds no decided `verify`
 * step. `review` used to refuse such a head at its entry (`assertHeadIsVerified`: "no decided green
 * verify ... named a verified head"), so a delivered direct head shipped with no review at all. On
 * (the shipped default), `review` runs on it: the seats read the head as unverified, which is what
 * the acceptance anchor already says. A direct run then ends at `handback` after either review
 * verdict, because `ci` and `land` need a verified head this route does not make (`lean/machine.ts`).
 * Off (`"0"`), review refuses at entry, as before.
 *
 * Only the literal `"0"` turns it off. Read when the review step starts.
 */
import type { Step } from "./lean/state.ts";

/** Whether `review` runs on a delivered direct head. */
export function leanDirectReviewEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_REVIEW !== "0";
}

/** A run whose head came from the direct step and that never reached a decided `verify`. */
export function isDirectOnlyRun(steps: readonly Step[]): boolean {
  const delivered = steps.some((s) => s.state === "direct" && s.outcome?.kind === "delivered");
  const verified = steps.some((s) => s.state === "verify" && s.outcome !== undefined);
  return delivered && !verified;
}
