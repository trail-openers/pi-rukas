/**
 * plan-driver-entry — base-tree setup and the result-level timing envelope.
 *
 * The pipeline body stays in plan-driver.ts; this leaf owns the one wrapper
 * that can add observations to every return, including early halts and
 * cancellation, without threading a field through each halt builder.
 */
import { type PlanBase, withPlanBase } from "./plan-base-tree.ts";
import { type PlanChildDuration, attachPlanChildDurations } from "./plan-child-timing.ts";
import type { PlanTarget } from "./plan-target.ts";
import type { PlanDriverInput, PlanResult } from "./plan-types.ts";
import { runWithSessionRepoRoot } from "./session-repo-root.ts";
import type { DriverHost } from "./work-driver-host.ts";

/** Options of {@link runPlanPipeline}. */
export interface PlanPipelineOptions {
  /**
   * #1541 review (MEDIUM) — the tool path passes the async-job's own signal, so
   * dispatch_kill / session shutdown stop the run. Omitted: the run cannot be killed.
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
  /** Test seam for the git common dir in the /plan public-text fold. */
  gitCommonDir?: string;
  /** Test seam for the /plan public-text fold; production uses HOME/os.homedir(). */
  homeDir?: string;
  /** Test seam for literal/realpath spellings in the /plan fold. */
  realpath?: (dir: string) => string;
}

export type PlanPipelineRunOptions = PlanPipelineOptions & {
  /** Internal collector shared with the investigation and gate phases. */
  childDurations: PlanChildDuration[];
};

export type PlanPipelineRun = (
  pi: DriverHost,
  input: PlanDriverInput,
  repoRoot: string,
  base: PlanBase,
  opts: PlanPipelineRunOptions,
) => Promise<PlanResult>;

/** Bind the session wrapper and timing envelope to one pipeline implementation. */
export function planPipelineRunner(run: PlanPipelineRun) {
  return (
    pi: DriverHost,
    input: PlanDriverInput,
    repoRoot: string,
    opts: PlanPipelineOptions = {},
  ): Promise<PlanResult> =>
    runWithSessionRepoRoot(repoRoot, () => runPlanPipelineTimed(pi, input, repoRoot, opts, run));
}

/** Run the pipeline body and attach every row earned before any return or rejection. */
export async function runPlanPipelineTimed(
  pi: DriverHost,
  input: PlanDriverInput,
  repoRoot: string,
  opts: PlanPipelineOptions,
  run: PlanPipelineRun,
): Promise<PlanResult> {
  const root = opts.target?.repoRoot ?? repoRoot;
  const childDurations: PlanChildDuration[] = [];
  return withPlanBase(root, async (base) => {
    let result: PlanResult;
    try {
      result = await run(pi, input, root, base, {
        ...opts,
        childDurations,
      });
    } catch (error) {
      // Transport failures keep their rejection semantics; the report can still
      // name the children that finished before the failure.
      throw attachPlanChildDurations(error, childDurations);
    }
    // Keep policy-skip reports free of investigator and fallback paths.
    const homePathRefusal = result.filingFailure?.reason === "home-path-in-public-text";
    // A verbatim confirm can already carry replayed rows; a live pipeline
    // fills the collector instead. Never replace an existing result's rows
    // with an empty collector.
    const withRows =
      !homePathRefusal && childDurations.length > 0
        ? {
            ...result,
            childDurations: childDurations.map((row) => ({ ...row })),
          }
        : result;
    return base.baseFallback && !homePathRefusal
      ? { ...withRows, baseFallback: base.baseFallback }
      : withRows;
  });
}
