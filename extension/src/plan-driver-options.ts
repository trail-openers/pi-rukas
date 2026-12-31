/** Options for one compiled plan pipeline run. */
import type { PlanTarget } from "./plan-target.ts";

/** Options of {@link runPlanPipeline}. */
export interface PlanPipelineOptions {
  /**
   * #1541 review (MEDIUM) — the tool path passes the async-job's own signal, so
   * dispatch_kill / session shutdown stop the run. Omitted: the run cannot be
   * killed.
   */
  signal?: AbortSignal;
  /**
   * #1854: the repository this run files into, resolved by the tool BEFORE it
   * launched the job (`plan-target.ts`). Absent → the `repoRoot` argument, the
   * session repository (the pre-#1854 behaviour). Supplied, every consumer keys off
   * the TARGET: the base tree the children read, the cache lineage, the inventory's
   * forge, the label gate, the create call and the dropped artifact. A property of
   * the options rather than a fifth positional argument, so the signal stays in the
   * call's object position where the kill-path canary reads it.
   */
  target?: PlanTarget;
}
