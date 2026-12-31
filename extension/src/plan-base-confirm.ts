/** Early, no-draft outcome for a reviewed confirm whose plan base is unavailable. */
import { planBaseProbeEnabled } from "./plan-base-probe-switch.ts";
import type { PlanBase } from "./plan-base-tree.ts";
import { buildPlanResult } from "./plan-driver-halt.ts";
import type { PlanGitState } from "./plan-investigation-cache.ts";
import type { PlanDriverInput, PlanPhaseTiming, PlanResult } from "./plan-types.ts";
import { classifyPlanType, planTitle } from "./plan-types.ts";

/**
 * A stubbed cache can answer a confirm even when the fixture has no base SHA;
 * only a genuinely unavailable git state takes this early return. The master
 * cache switch off restores the old pipeline, as does the probe switch off.
 */
export function unresolvedBaseConfirm(
  input: PlanDriverInput,
  base: PlanBase,
  git: PlanGitState | undefined,
  finishTimings: () => PlanPhaseTiming[],
): PlanResult | undefined {
  if (
    input.dryRun ||
    input.reviewedDigest === undefined ||
    !planBaseProbeEnabled() ||
    process.env.PI_ENSEMBLE_PLAN_CACHE === "0" ||
    git !== undefined ||
    base.baseSha !== undefined ||
    !base.baseFallback
  ) {
    return undefined;
  }
  const reason = base.baseFallback;
  const type = classifyPlanType(input.descriptor, input.type);
  return buildPlanResult({
    type,
    title: planTitle(input.descriptor, type, input.title),
    spec: "(spec not drafted — the plan base did not resolve)",
    gaps: [],
    priorContext: [],
    baseResolutionFailed: { reason },
    timings: finishTimings(),
  });
}
