/** Wall-clock and model observations for plan investigation and gate children. */
import type { PlanPhaseTiming } from "./plan-types.ts";
import type { DispatchResult } from "./types.ts";

/** One investigation child's observed wall-clock duration and reported model. */
export interface PlanChildDuration {
  name: string;
  durationMs: number;
  /** Pi's reported model id; absent when the child did not report one. */
  model?: string;
  /** True when the row was replayed from an earlier cached investigation. */
  replayed?: boolean;
}

/** One gap-gate dispatch, including the strict-format retry as its own row. */
export interface PlanGateRoundDuration extends PlanChildDuration {
  round: number;
  retry: boolean;
}

export interface PlanDurationCapture {
  childDurations?: PlanChildDuration[];
  gateRounds?: PlanGateRoundDuration[];
}

/** The dispatch fields needed by plan telemetry. */
export interface DispatchObservation {
  ok: boolean;
  text: string;
  toolUses: unknown[];
  durationMs?: number;
  ms?: number;
  /** The public spawn field, which can contain a requested-model backfill. */
  model?: string;
  /** Pi's metadata, captured before that backfill. */
  reportedModel?: string;
}

/** Turn a spawn-level rejection into the same failed-result shape as a child exit. */
export async function settleDispatch<T extends DispatchObservation>(
  dispatch: () => Promise<T>,
  startedAt: number,
  role: string,
): Promise<T | DispatchResult> {
  try {
    return await dispatch();
  } catch (error) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    return {
      role,
      ok: false,
      text: error instanceof Error ? error.message : String(error),
      toolUses: [],
      ms: durationMs,
      durationMs,
      exitCode: 1,
    };
  }
}

export function isDurationMs(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function isModelId(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0) return false;
  return ![...value].some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029;
  });
}

/** Build a row without inventing a model id or a cached zero duration. */
export function childDurationFromDispatch(
  name: string,
  result: DispatchObservation | undefined,
  startedAt: number,
  replayed = false,
): PlanChildDuration {
  const reported = isDurationMs(result?.durationMs) ? result.durationMs : result?.ms;
  const durationMs = isDurationMs(reported) ? reported : Math.max(0, Date.now() - startedAt);
  const model = isModelId(result?.reportedModel) ? result.reportedModel : undefined;
  return {
    name,
    durationMs,
    ...(model === undefined ? {} : { model }),
    ...(replayed ? { replayed: true } : {}),
  };
}

/** Rows for a barrier, in child order: duplicate risk first, then its angles. */
export function investigationDurationRows(
  barrier: {
    findings: Array<{ name: string; durationMs?: number; model?: string }>;
    duplicateRiskTiming?: PlanChildDuration;
  },
  replayed = false,
): PlanChildDuration[] {
  const rows: PlanChildDuration[] = [];
  if (
    barrier.duplicateRiskTiming &&
    isDurationMs(barrier.duplicateRiskTiming.durationMs) &&
    (!replayed || barrier.duplicateRiskTiming.durationMs > 0)
  ) {
    rows.push({
      ...barrier.duplicateRiskTiming,
      ...(replayed ? { replayed: true } : {}),
    });
  }
  for (const finding of barrier.findings) {
    if (!isDurationMs(finding.durationMs) || (replayed && finding.durationMs === 0)) continue;
    rows.push({
      name: finding.name,
      durationMs: finding.durationMs,
      ...(isModelId(finding.model) ? { model: finding.model } : {}),
      ...(replayed ? { replayed: true } : {}),
    });
  }
  return rows;
}

/** Mark cached rows as replayed; zero is omitted because it is not a measurement. */
export function replayDurationRows<T extends PlanChildDuration>(rows: T[] | undefined): T[] {
  return (rows ?? [])
    .filter((row) => row.durationMs > 0)
    .map((row) => ({ ...row, replayed: true }));
}

/** Collect rows attached to phase timings by phaseTimer's capture seam. */
export function durationRowsFromTimings(
  timings: PlanPhaseTiming[],
  key: "childDurations",
): PlanChildDuration[];
export function durationRowsFromTimings(
  timings: PlanPhaseTiming[],
  key: "gateRounds",
): PlanGateRoundDuration[];
export function durationRowsFromTimings(
  timings: PlanPhaseTiming[],
  key: "childDurations" | "gateRounds",
): PlanChildDuration[] | PlanGateRoundDuration[] {
  return timings.flatMap((timing) => timing[key] ?? []);
}

/** Keep telemetry off the public phase-timing JSON shape while retaining it internally. */
export function attachDurationRows(
  timing: PlanPhaseTiming,
  rows: PlanDurationCapture | undefined,
): void {
  if (!rows) return;
  if (rows.childDurations) {
    Object.defineProperty(timing, "childDurations", {
      value: rows.childDurations,
      enumerable: false,
    });
  }
  if (rows.gateRounds) {
    Object.defineProperty(timing, "gateRounds", {
      value: rows.gateRounds,
      enumerable: false,
    });
  }
}
