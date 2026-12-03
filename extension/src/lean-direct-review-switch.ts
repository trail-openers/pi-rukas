import { directGreenOf } from "./lean-certified-head.ts";
import { ReviewInfraError } from "./lean/review-errors.ts";
import type { Step } from "./lean/state.ts";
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
import type { DispatchUsageRow } from "./lean/step-budget.ts";

/** Whether `review` runs on a delivered direct head. */
export function leanDirectReviewEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_REVIEW !== "0";
}

/**
 * Whether `review` on a direct-only run REPORTS a blocking finding instead of running its fix wave.
 * pi-ab-bench c45: the wave pushed on 2 of 9 direct heads and hurt both on the hidden tests (fromager
 * 7/7 -> 1/7), with no gate checking the pushed head. On (the shipped default), a blocking review of a
 * direct head ends the step without a push: the head stays the direct head and the handback names
 * the findings. Off (`"0"`), the one fix wave runs, as in the release before. Only `"0"` turns it off.
 */
export function leanDirectReviewReportOnlyEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_REVIEW_REPORT_ONLY !== "0";
}

/** A direct head is reported, not fixed: throws before the fix wave when the switch is on. */
export function reportOnlyStop(
  directReview: boolean,
  verdict: string,
  rows: DispatchUsageRow[],
): void {
  if (directReview && leanDirectReviewReportOnlyEnabled())
    throw new ReviewInfraError(
      `review blocked the direct head (${verdict}); report only, no fix wave on this route`,
      rows,
    );
}

/** A run whose head came from the direct step and that never reached a decided `verify`. */
export function isDirectOnlyRun(steps: readonly Step[]): boolean {
  const delivered = steps.some((s) => s.state === "direct" && s.outcome?.kind === "delivered");
  const verified = steps.some((s) => s.state === "verify" && s.outcome !== undefined);
  return delivered && !verified;
}

/** Why no head of a direct-only run is verified: the handback's own words for the head it records. */
export function directUnverifiedReason(steps: readonly Step[]): string {
  const judged = directGreenOf([...steps]) ?? "no `verify` step judged this head";
  return `this head came from the direct step, and that route has no frozen contract: ${judged}`;
}

/**
 * The cause a direct-only run's handback states after review decided: the verdict, and why the head
 * is a draft instead of landed. An errored review keeps the causes the log already gives.
 */
export function directReviewCause(steps: readonly Step[]): string | undefined {
  if (!leanDirectReviewEnabled() || !isDirectOnlyRun(steps)) return undefined;
  const review = [...steps].reverse().find((s) => s.state === "review" && s.outcome !== undefined);
  const kind = review?.outcome?.kind;
  // #2751: a proof fix loop ran, so its counts and the REMAINING findings lead the handback.
  const fix = /^direct proof review at [0-9a-f]{12}, (proof fix: .*?); findings=/.exec(
    review?.outcome?.reason ?? "",
  )?.[1];
  if (kind === "done" && fix !== undefined)
    return `review's ${fix}; the head stays a draft because ${directUnverifiedReason(steps)}`;
  if (kind === "done")
    return `review approved the direct head; it stays a draft because ${directUnverifiedReason(steps)}`;
  if (kind === "fixed")
    return `review fixed findings on the direct head and pushed the fix; it stays a draft because ${directUnverifiedReason(steps)}`;
  return undefined;
}
