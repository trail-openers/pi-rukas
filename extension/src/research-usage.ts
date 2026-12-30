/**
 * research-usage — per-dispatch transcript paths and usage totals for /research.
 *
 * The dispatch wrapper pins the run id and transcript path before calling the
 * dispatch seam. The reader later uses that stored path; it never derives a
 * date again, which keeps a midnight rollover from changing the file it reads.
 */
import { stat } from "node:fs/promises";
import path from "node:path";
import type { ResearchDispatchFn } from "./research-driver.ts";
import type { ResearchDispatchUsage, ResearchRunUsage, ResearchTier } from "./research-types.ts";
import { readTranscriptUsage } from "./runs-viewer.ts";
import { makeRunId, transcriptPathFor } from "./spawn-support.ts";

export interface ResearchDispatchRecord {
  label: string;
  role: string;
  kind: string;
  runId?: string;
  transcriptPath?: string;
  /** The production spawn reported a session path, even if none was written. */
  reportedTranscriptPath?: boolean;
  /** The spawn seam notified that the child process was created. */
  spawned?: boolean;
  /** False for a dispatch refused before a child spawned. */
  started: boolean;
}

/** Track one dispatch without changing its result or error behaviour. */
export function trackResearchDispatch(
  dispatch: ResearchDispatchFn,
  records: ResearchDispatchRecord[],
): ResearchDispatchFn {
  return (async (pi, spec, opts = {}) => {
    const runId = spec.runId ?? makeRunId();
    const transcriptPath = path.resolve(transcriptPathFor(spec.role, runId));
    const record: ResearchDispatchRecord = {
      label: opts.label ?? spec.role,
      role: spec.role,
      kind: opts.researchKind ?? "retrieve",
      runId,
      transcriptPath,
      started: opts.signal?.aborted !== true,
    };
    records.push(record);
    let spawned = false;
    try {
      const result = await dispatch(
        pi,
        { ...spec, runId },
        {
          ...opts,
          transcriptPath,
          onSpawn: () => {
            spawned = true;
            record.spawned = true;
            record.started = true;
            opts.onSpawn?.();
          },
        },
      );
      record.reportedTranscriptPath = typeof result.transcriptPath === "string";
      // An aborted dispatch can return a synthetic, never-spawned result. A
      // normal result, or one with a real transcript, means the child ran.
      if (result.killCause === "abort" && !result.transcriptPath && !spawned) {
        record.started = false;
      } else if (result.killCause !== "abort" || result.transcriptPath) {
        record.started = true;
      }
      return result;
    } catch (err) {
      // Only a rejection with no spawn notification is a pre-spawn refusal.
      // A transcript written by a stub is reconciled by collectResearchUsage.
      if (!spawned) record.started = false;
      throw err;
    }
  }) as ResearchDispatchFn;
}

export function researchDispatchLabel(angleName: string): string {
  return `research-${angleName}`.slice(0, 24);
}

/** Placeholders for dispatches that a halted run never reached. */
export function plannedResearchDispatches(
  records: readonly ResearchDispatchRecord[],
  tier: ResearchTier,
  angleSpecs: readonly { name: string }[],
): ResearchDispatchRecord[] {
  const planned: ResearchDispatchRecord[] = [];
  for (const angle of angleSpecs) {
    const label = researchDispatchLabel(angle.name);
    if (!records.some((record) => record.label === label)) {
      planned.push({
        label,
        role: "explore",
        kind: "retrieve",
        started: false,
      });
    }
  }
  if (tier === "deep" && !records.some((record) => record.kind === "entail")) {
    planned.push({
      label: "research-entailment",
      role: "explore",
      kind: "entail",
      started: false,
    });
  }
  if (tier === "adoption" && !records.some((record) => record.kind === "memo-synthesis")) {
    planned.push({
      label: "research-memo-synthesis",
      role: "explore",
      kind: "memo-synthesis",
      started: false,
    });
  }
  return planned;
}

async function pathExists(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}

/** Whether a halt has a child-session record worth preserving. */
export async function hasResearchTranscriptEvidence(
  records: readonly ResearchDispatchRecord[],
): Promise<boolean> {
  for (const record of records) {
    if (!record.started || record.spawned || record.reportedTranscriptPath) return true;
    if (record.transcriptPath && (await pathExists(record.transcriptPath))) return true;
  }
  return false;
}

/** Read every started dispatch and fold complete + partial usage into totals. */
export async function collectResearchUsage(
  records: readonly ResearchDispatchRecord[],
): Promise<ResearchRunUsage> {
  const dispatches: ResearchDispatchUsage[] = [];
  const totals: ResearchRunUsage["totals"] = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    counted: 0,
    partial: 0,
    unknown: 0,
    notStarted: 0,
    costIncomplete: 0,
  };
  for (const record of records) {
    // A stub can reject after writing a transcript. The pinned path is unique
    // to this dispatch, so its presence is evidence that a child did start.
    const pinnedExists = record.transcriptPath ? await pathExists(record.transcriptPath) : false;
    const started = record.started || pinnedExists;
    if (!started) {
      dispatches.push({
        label: record.label,
        role: record.role,
        kind: record.kind,
        ...(record.transcriptPath ? { transcriptPath: record.transcriptPath } : {}),
        status: "not started",
      });
      totals.notStarted++;
      continue;
    }
    const usage = record.transcriptPath
      ? await readTranscriptUsage(record.transcriptPath)
      : undefined;
    if (!usage) {
      dispatches.push({
        label: record.label,
        role: record.role,
        kind: record.kind,
        ...(record.transcriptPath ? { transcriptPath: record.transcriptPath } : {}),
        status: "unknown",
      });
      totals.unknown++;
      continue;
    }
    const complete = usage.cost !== undefined && usage.costComplete !== false;
    const status = complete ? "complete" : "partial";
    dispatches.push({
      label: record.label,
      role: record.role,
      kind: record.kind,
      ...(record.transcriptPath ? { transcriptPath: record.transcriptPath } : {}),
      status,
      usage,
    });
    totals.counted++;
    if (status === "partial") totals.partial++;
    totals.input += usage.input;
    totals.output += usage.output;
    totals.cacheRead += usage.cacheRead;
    totals.cacheWrite += usage.cacheWrite;
    totals.cost += usage.cost ?? 0;
    if (usage.cost === undefined || usage.costComplete === false) totals.costIncomplete++;
  }
  return { dispatches, totals };
}
