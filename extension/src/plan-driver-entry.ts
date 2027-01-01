/**
 * plan-driver-entry — base-tree setup and the result-level timing envelope.
 *
 * The pipeline body stays in plan-driver.ts; this leaf owns the one wrapper
 * that can add observations to every return, including early halts and
 * cancellation, without threading a field through each halt builder.
 */
import { planGitCommonDir } from "./plan-base-probe.ts";
import { type PlanBase, withPlanBase } from "./plan-base-tree.ts";
import { type PlanChildDuration, attachPlanChildDurations } from "./plan-child-timing.ts";
import { haltResult } from "./plan-driver-halt.ts";
import { scrubPlanOriginal } from "./plan-original.ts";
import type { PlanTarget } from "./plan-target.ts";
import { type PlanDriverInput, type PlanResult, classifyPlanType } from "./plan-types.ts";
import { PLAN_PATH_SCRUB_PROBE_DETAIL } from "./plan-validate.ts";
import { type PlanPublicTextOptions, scrubPlanPublicText } from "./public-hygiene-normalise.ts";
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
  /** Host-path scrub seams; tests inject scratch roots instead of the host home. */
  gitCommonDir?: string;
  homeDir?: string;
  realpath?: (dir: string) => string;
}

export interface PlanRunPublicText {
  hygiene: PlanPublicTextOptions;
  labels?: string[];
  provenance?: PlanDriverInput["provenance"];
}

export type PlanPipelineRunOptions = PlanPipelineOptions & {
  /** Internal collector shared with the investigation and gate phases. */
  childDurations: PlanChildDuration[];
  hygiene: PlanPublicTextOptions;
  publicText: PlanRunPublicText;
};

export type PlanPipelineRun = (
  pi: DriverHost,
  input: PlanDriverInput,
  repoRoot: string,
  base: PlanBase,
  opts: PlanPipelineRunOptions,
) => Promise<PlanResult>;

/** Run the pipeline body and attach every row earned before any return or rejection. */
export async function runPlanPipelineTimed(
  pi: DriverHost,
  input: PlanDriverInput,
  repoRoot: string,
  opts: PlanPipelineOptions,
  run: PlanPipelineRun,
): Promise<PlanResult> {
  const root = opts.target?.repoRoot ?? repoRoot;
  let gitCommonDir = opts.gitCommonDir;
  if (gitCommonDir === undefined) {
    try {
      gitCommonDir = await planGitCommonDir(root);
    } catch {
      return haltResult({
        type: classifyPlanType(input.descriptor, input.type),
        title: "(not filed)",
        spec: "(spec not filed — repository path scrubbing unavailable)",
        priorContext: [],
        failure: {
          reason: "home-path-in-public-text",
          detail: PLAN_PATH_SCRUB_PROBE_DETAIL,
        },
        timings: [],
      });
    }
  }
  const hygiene = { repoRoot: root, gitCommonDir, homeDir: opts.homeDir, realpath: opts.realpath };
  const provenance = input.provenance
    ? {
        ...input.provenance,
        line: scrubPlanPublicText(input.provenance.line, hygiene).text,
      }
    : undefined;
  const publicText = { hygiene, labels: input.labels, provenance };
  const cleanInput =
    input.provenance || input.original
      ? {
          ...input,
          ...(input.provenance ? { provenance } : {}),
          ...(input.original
            ? {
                original: scrubPlanOriginal(
                  input.original,
                  (text) => scrubPlanPublicText(text, hygiene).text,
                ),
              }
            : {}),
        }
      : input;
  const childDurations: PlanChildDuration[] = [];
  return withPlanBase(root, async (base) => {
    let result: PlanResult;
    try {
      result = await run(pi, cleanInput, root, base, {
        ...opts,
        childDurations,
        hygiene,
        publicText,
      });
    } catch (error) {
      // Transport failures keep their rejection semantics; the report can still
      // name the children that finished before the failure.
      throw attachPlanChildDurations(error, childDurations);
    }
    // A verbatim confirm can already carry replayed rows; a live pipeline
    // fills the collector instead. Never replace an existing result's rows
    // with an empty collector.
    const withRows =
      childDurations.length > 0
        ? {
            ...result,
            childDurations: childDurations.map((row) => ({ ...row })),
          }
        : result;
    return base.baseFallback
      ? { ...withRows, baseFallback: scrubPlanPublicText(base.baseFallback, hygiene).text }
      : withRows;
  });
}
