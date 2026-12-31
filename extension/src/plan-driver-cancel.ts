/**
 * plan-driver-cancel — the cancellation halt for a killed /plan run (#1541).
 *
 * Since #1044 the plan pipeline runs in a background job, and since #1541 the
 * job's AbortSignal reaches the pipeline, so `dispatch_kill` and session
 * shutdown stop it between phases. This module owns what such a run *returns*:
 * a `PlanResult` carrying `cancelled`, which plan-tool.ts's renderer turns into
 * a `PLAN CANCELLED` headline instead of letting a half-built draft reach the
 * operator under a "PLAN FILED" / "PLAN DRY-RUN" head the run never earned.
 *
 * Split out of plan-driver.ts at the AGENTS.md §12 size cap.
 */
import type { PlanChildDuration } from "./plan-child-timing.ts";
import { haltResult } from "./plan-driver-halt.ts";
import {
  type PlanDriverInput,
  type PlanPhaseTiming,
  type PlanResult,
  classifyPlanType,
  planTitle,
} from "./plan-types.ts";
import { killedBy } from "./session-shutdown.ts";

/**
 * The early-return halt for a kill observed at a phase boundary. `phase` is
 * the phase that had just completed — the report names it so the operator
 * knows how far the run got and what it paid for before the kill landed.
 */
export function cancelledResult(
  signal: AbortSignal | undefined,
  input: PlanDriverInput,
  phase: string,
  priorContext: { source: string; fact: string }[],
  timings: PlanPhaseTiming[],
  childDurations?: PlanChildDuration[],
): PlanResult {
  const type = classifyPlanType(input.descriptor, input.type);
  return {
    ...haltResult({
      type,
      title: planTitle(input.descriptor, type, input.title),
      spec: "(spec not drafted — the run was killed before it completed)",
      priorContext,
      failure: { reason: "cancelled", detail: `killed during the ${phase} phase` },
      timings,
      childDurations,
    }),
    cancelled: { by: killedBy(signal), phase },
  };
}
