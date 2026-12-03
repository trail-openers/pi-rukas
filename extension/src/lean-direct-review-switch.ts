import { directGreenOf } from "./lean-certified-head.ts";
import { leanDirectCertifyEnabled } from "./lean-direct-certify-switch.ts";
import type { DirectMoved } from "./lean-direct-fields.ts";
import { ReviewInfraError } from "./lean/review-errors.ts";
import { type Step, newestDecided } from "./lean/state.ts";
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

/** The head the newest decided direct step delivered. */
const directHeadOf = (steps: readonly Step[]): string | undefined =>
  newestDecided([...steps], "direct")?.outcome?.directHead;

/**
 * Where `review` left the branch when that is not the direct head, or `undefined`: the head the proof
 * review saved, or the one an ordinary fix wave pushed, which a `fixed` review may not have named.
 */
function movedOf(steps: readonly Step[]): Partial<DirectMoved> | undefined {
  const oc = newestDecided([...steps], "review")?.outcome;
  const wave = oc?.review?.waves.at(-1)?.head;
  const moved = oc?.directMoved ?? (wave === undefined ? undefined : { head: wave });
  if (moved === undefined) return oc?.kind === "fixed" ? {} : undefined;
  return moved.head === directHeadOf(steps) ? undefined : moved;
}

/** The newest head this run's record names for a direct-only run's branch. */
export const directRunHead = (steps: readonly Step[]): string | undefined =>
  movedOf(steps)?.head ?? directHeadOf(steps);

/**
 * Why no head of a direct-only run is verified: the handback's own words for the head it records. The
 * direct gate read the direct head alone, so its green is told only while that is the head.
 */
export function directUnverifiedReason(steps: readonly Step[]): string {
  const unjudged = "no `verify` step judged this head";
  const moved = movedOf(steps);
  if (moved === undefined)
    return `this head came from the direct step, and that route has no frozen contract: ${directGreenOf([...steps]) ?? unjudged}`;
  const name = (sha: string | undefined): string =>
    sha === undefined ? "" : ` \`${sha.slice(0, 12)}\``;
  const it = moved.head === undefined ? " it" : name(moved.head);
  const gate = !leanDirectCertifyEnabled()
    ? ""
    : moved.gate === undefined
      ? `; no gate of this run read${it}`
      : `; the fix loop's own gate read${it} as ${moved.gate}`;
  return `this head came after the direct step's head${name(directHeadOf(steps))}, and that route has no frozen contract: ${unjudged}${gate}`;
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
    return `review approved the ${movedOf(steps) === undefined ? "direct head" : "head"}; it stays a draft because ${directUnverifiedReason(steps)}`;
  if (kind === "fixed")
    return `review fixed findings on the direct head and pushed the fix; it stays a draft because ${directUnverifiedReason(steps)}`;
  return undefined;
}
