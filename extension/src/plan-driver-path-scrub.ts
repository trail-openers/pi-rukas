/** The policy halt for a /plan run whose path scrub could not be initialized. */
import type { PlanBase } from "./plan-base-tree.ts";
import { unresolvedBaseConfirm } from "./plan-driver-cache.ts";
import { haltResult } from "./plan-driver-halt.ts";
import { resolvePlanGitState } from "./plan-investigation-cache.ts";
import type { PlanDriverInput, PlanPhaseTiming, PlanResult, PlanType } from "./plan-types.ts";
import { PLAN_PATH_SCRUB_PROBE_DETAIL } from "./plan-validate.ts";

/** Resolve the base confirmation first, then refuse without exposing the unresolved path. */
export async function pathScrubFailureHalt(args: {
  input: PlanDriverInput;
  repoRoot: string;
  base: PlanBase;
  type: PlanType;
  finishTimings: () => PlanPhaseTiming[];
  targetIdentity?: string;
}): Promise<PlanResult> {
  const gitState = await resolvePlanGitState(args.repoRoot, args.base);
  const baseHalt = unresolvedBaseConfirm(
    args.input,
    args.base,
    gitState,
    args.finishTimings,
    args.targetIdentity,
  );
  if (baseHalt) return baseHalt;
  return haltResult({
    type: args.type,
    title: "(not filed)",
    spec: "(spec not filed — repository path scrubbing unavailable)",
    priorContext: [],
    failure: {
      reason: "home-path-in-public-text",
      detail: PLAN_PATH_SCRUB_PROBE_DETAIL,
    },
    timings: args.finishTimings(),
  });
}
