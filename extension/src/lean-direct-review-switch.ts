import { directGreenOf } from "./lean-certified-head.ts";
import { leanDirectCertifyEnabled } from "./lean-direct-certify-switch.ts";
import type { DirectMoved } from "./lean-direct-fields.ts";
import { leanDirectLandEnabled } from "./lean-direct-land-switch.ts";
import { ReviewInfraError } from "./lean/review-errors.ts";
import { type Step, newestDecided } from "./lean/state.ts";
/**
 * lean-direct-review-switch — the ONE reader of the switch that lets `review` judge a delivered
 * direct head.
 *
 * A direct head is delivered before any test contract exists, so the run holds no decided `verify`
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
 * Where the branch is when that is not the direct head, or `undefined`. `onOrigin` is the head origin
 * answered with, and it decides: what the run recorded is then read only for the gate reading of that very
 * head. Without it the record decides: the head the proof review saved, or the one an ordinary fix wave
 * pushed, which a `fixed` review may not have named.
 */
function movedOf(steps: readonly Step[], onOrigin?: string): Partial<DirectMoved> | undefined {
  const oc = newestDecided([...steps], "review")?.outcome;
  const direct = directHeadOf(steps);
  const wave = oc?.review?.waves.at(-1)?.head;
  const saved = oc?.directMoved ?? (wave === undefined ? undefined : { head: wave });
  if (onOrigin !== undefined && direct !== undefined) {
    if (onOrigin === direct) return undefined;
    return saved?.head === onOrigin ? saved : { head: onOrigin };
  }
  if (saved === undefined) return oc?.kind === "fixed" ? {} : undefined;
  return saved.head === direct ? undefined : saved;
}

/** The newest head this run's record names for a direct-only run's branch. */
export const directRunHead = (steps: readonly Step[]): string | undefined =>
  movedOf(steps)?.head ?? directHeadOf(steps);

/**
 * Why no head of a direct-only run is verified: the handback's own words for the head it records. The
 * direct gate read the direct head alone, so its green is told only while that is the head.
 */
export function directUnverifiedReason(steps: readonly Step[], onOrigin?: string): string {
  const route = "that route has no frozen contract";
  const unjudged = "no `verify` step judged";
  const moved = movedOf(steps, onOrigin);
  if (moved === undefined)
    return `this head came from the direct step, and ${route}: ${directGreenOf([...steps]) ?? `${unjudged} this head`}`;
  const name = (sha: string | undefined): string =>
    sha === undefined ? "" : ` \`${sha.slice(0, 12)}\``;
  const direct = `the direct step's head${name(directHeadOf(steps))}`;
  const gates = leanDirectCertifyEnabled();
  if (moved.head === undefined)
    return `the fix's head was not recorded, so where origin was not read ${direct} stands in for it, and ${route}: ${unjudged} the fix${gates ? "; no gate of this run read the fix" : ""}`;
  const gate = !gates
    ? ""
    : moved.gate === undefined
      ? `; no gate of this run read${name(moved.head)}`
      : `; the fix loop's own gate read${name(moved.head)} as ${moved.gate}`;
  return `this head is not ${direct}, and ${route}: ${unjudged} this head${gate}`;
}

/**
 * The cause a direct-only run's handback states after review decided: the verdict, and why the head
 * is a draft instead of landed. An errored review keeps the causes the log already gives.
 */
export function directReviewCause(steps: readonly Step[], onOrigin?: string): string | undefined {
  if (!leanDirectReviewEnabled() || !isDirectOnlyRun(steps)) return undefined;
  const review = [...steps].reverse().find((s) => s.state === "review" && s.outcome !== undefined);
  const kind = review?.outcome?.kind;
  const withheld = review?.outcome?.directCertificate?.causes ?? [];
  if (leanDirectLandEnabled() && withheld.length > 0)
    return `review's certificate withholds the direct head (${withheld.join(", ")}); it stays a draft`;
  // #2751: a proof fix loop ran, so its counts and the REMAINING findings lead the handback.
  const fix = /^direct proof review at [0-9a-f]{12}, (proof fix: .*?); findings=/.exec(
    review?.outcome?.reason ?? "",
  )?.[1];
  if (kind === "done" && fix !== undefined)
    return `review's ${fix}; the head stays a draft because ${directUnverifiedReason(steps, onOrigin)}`;
  if (kind === "done")
    return `${movedOf(steps, onOrigin) === undefined ? "review approved the direct head; it" : "review ended done; the shipped head"} stays a draft because ${directUnverifiedReason(steps, onOrigin)}`;
  if (kind === "fixed")
    return `review fixed findings on the direct head and pushed the fix; it stays a draft because ${directUnverifiedReason(steps, onOrigin)}`;
  return undefined;
}
