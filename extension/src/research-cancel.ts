/**
 * research-cancel — the cancellation halt for a killed /research run (#1541).
 *
 * The mirror of plan-driver-cancel.ts for the research spine: when the async
 * job's AbortSignal fires between phases, the run returns a `ResearchResult`
 * carrying `cancelled`, which research-tool.ts renders as `RESEARCH CANCELLED`.
 * Without it a kill mid-retrieval renders the all-angles-failed halt
 * ("RESEARCH HALTED — reporter-silent") and sends the operator after a reporter
 * extension that was never the problem.
 *
 * The "who killed it" wording (`killedBy`) is shared with the plan spine and
 * lives in session-shutdown.ts, beside the shutdown flag it reads — this module
 * is the research-side reader of that one fact.
 *
 * Split out of research-driver.ts at the AGENTS.md §12 size cap.
 *
 * A killed or halted run still owes an audit trail: children that ran have
 * their transcripts folded into the sidecar, and dispatches the run never
 * reached are listed as not started. No research artifact is produced from a
 * partial run.
 */
import path from "node:path";
import type { PlanPhaseTiming } from "./plan-types.ts";
import { resolveArtifactPaths, slugify, writeProvenance } from "./research-artifact.ts";
import type { AngleRun, ResearchResult, ResearchTier } from "./research-types.ts";
import {
  type ResearchDispatchRecord,
  collectResearchUsage,
  hasResearchTranscriptEvidence,
  plannedResearchDispatches,
} from "./research-usage-core.ts";
import { killedBy } from "./session-shutdown.ts";
import { trace } from "./trace.ts";

export { killedBy };

interface ResearchUsageContext {
  topic: string;
  tier: ResearchTier;
  date: string;
  repoRoot: string;
  angleSpecs: readonly { name: string }[];
  records: readonly ResearchDispatchRecord[];
  timings: PlanPhaseTiming[];
}

/** Write the usage sidecar for any result that ended before a full artifact. */
async function withResearchUsage(
  result: ResearchResult,
  args: ResearchUsageContext,
): Promise<ResearchResult> {
  const records = [
    ...args.records,
    ...plannedResearchDispatches(args.records, args.tier, args.angleSpecs),
  ];
  const usage = await collectResearchUsage(records);
  let provenancePath: string | undefined;
  try {
    const paths = await resolveArtifactPaths(args.repoRoot, slugify(args.topic));
    await writeProvenance(
      args.repoRoot,
      {
        topic: result.topic,
        tier: result.tier,
        date: args.date,
        pinnedCommit: result.pinnedCommit,
        angles: result.angles,
        claims: result.claims,
        abstained: result.abstained,
        provenanceBasename: path.basename(paths.provenancePath),
        entailment: result.entailment,
        timings: result.timings,
        usage,
      },
      paths,
    );
    provenancePath = paths.provenancePath;
  } catch (err) {
    trace(`research-driver: cancellation provenance write failed: ${(err as Error).message}`);
  }
  return { ...result, provenancePath, usage, timings: result.timings };
}

export async function cancelledResearchResult(
  args: ResearchUsageContext & {
    signal: AbortSignal | undefined;
    angles: AngleRun[];
    phase: string;
  },
): Promise<ResearchResult> {
  const result: ResearchResult = {
    topic: args.topic,
    tier: args.tier,
    angles: args.angles,
    claims: [],
    pinnedCommit: "unknown",
    abstained: false,
    memory: {
      outcome: "skipped",
      detail: "run cancelled — nothing durable to point at",
    },
    cancelled: { by: killedBy(args.signal), phase: args.phase },
    timings: args.timings,
  };
  return withResearchUsage(result, args);
}

/** Build the reporter-preflight halt with not-started dispatch placeholders. */
export async function reporterMissingResearchResult(
  args: ResearchUsageContext & { error: Error },
): Promise<ResearchResult> {
  const { error, ...context } = args;
  return haltedResearchResult({
    ...context,
    base: {
      topic: args.topic,
      tier: args.tier,
      angles: args.angleSpecs.map((a) => ({
        name: a.name,
        ok: false,
        summary: "not dispatched — reporter extension missing",
        claims: [],
        backend: "parallel",
        failure: error.message,
      })),
      claims: [],
      pinnedCommit: "unknown",
      abstained: false,
      timings: [],
    },
    halt: { reason: "reporter-missing", detail: error.message },
    memory: {
      outcome: "skipped",
      detail: "reporter preflight failed — nothing to remember",
    },
    forceUsage: true,
  });
}

/** Add usage provenance to a verdict halt when a child session exists. */
export async function haltedResearchResult(
  args: ResearchUsageContext & {
    base: Omit<ResearchResult, "halt" | "memory">;
    halt: NonNullable<ResearchResult["halt"]>;
    memory: ResearchResult["memory"];
    /** Preserve not-started placeholders even when no child wrote a session. */
    forceUsage?: boolean;
  },
): Promise<ResearchResult> {
  const result: ResearchResult = {
    ...args.base,
    memory: args.memory,
    halt: args.halt,
    timings: args.timings,
  };
  if (!args.forceUsage && !(await hasResearchTranscriptEvidence(args.records))) return result;
  return withResearchUsage(result, args);
}
