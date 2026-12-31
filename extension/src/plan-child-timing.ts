/**
 * plan-child-timing — wall-clock and model observations for plan children.
 *
 * The dispatch result already carries `ms` and `model`; this module keeps the
 * plan-specific row shape and the small amount of timing plumbing out of the
 * pipeline modules. A row is observational only: it never changes dispatch,
 * retry, or barrier behaviour.
 */

export type PlanChildKind = "investigation" | "gap-gate";

export interface PlanChildDuration {
  /** AngleFindings.name for an angle, or the existing dispatch label for a marker child. */
  name: string;
  kind: PlanChildKind;
  /** Absent only when replaying a legacy cache entry that predates the field. */
  durationMs?: number;
  /** The model id reported by Pi; absent when the child did not report one. */
  model?: string;
  /** 1-based gap-gate round; investigation rows leave this absent. */
  round?: number;
  /** True for the strict-format retry of a gap-gate round. */
  retry?: boolean;
  /** True when the row came from a cached investigation rather than a live child. */
  replayed?: boolean;
}

export type PlanChildDurationIdentity = Omit<
  PlanChildDuration,
  "durationMs" | "model" | "replayed"
>;

export function reportedPlanDuration(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function reportedPlanModel(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Run one child and record its row in `finally`, so an ok:false result, a
 * killed child, and a rejected dispatch all retain the elapsed observation.
 * `ms` is preferred when Pi reported a valid one; otherwise the local clock
 * measures the same dispatch without changing its scheduling.
 */
export async function recordPlanChildDispatch<T extends { ms?: number; model?: string }>(
  run: () => Promise<T>,
  identity: PlanChildDurationIdentity,
  onRow: (row: PlanChildDuration) => void,
  now: () => number = Date.now,
): Promise<T> {
  const startedAt = now();
  let result: T | undefined;
  try {
    result = await run();
    return result;
  } finally {
    const elapsed = now() - startedAt;
    const durationMs =
      reportedPlanDuration(result?.ms) ??
      (Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : undefined);
    onRow({
      ...identity,
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(reportedPlanModel(result?.model) === undefined
        ? {}
        : { model: reportedPlanModel(result?.model) as string }),
    });
  }
}

/** Attach the row's observations to an angle without manufacturing a model. */
export function withPlanChildTiming<T extends { durationMs?: number; model?: string }>(
  finding: T,
  row: PlanChildDuration | undefined,
): T {
  if (!row) return finding;
  return {
    ...finding,
    ...(row.durationMs === undefined ? {} : { durationMs: row.durationMs }),
    ...(row.model === undefined ? {} : { model: row.model }),
  };
}

export interface PlanInvestigationTimingSource {
  findings: { name: string; durationMs?: number; model?: string }[];
  childDurations?: PlanChildDuration[];
  duplicateRiskDurationMs?: number;
  duplicateRiskModel?: string;
  duplicateRisk?: unknown;
  duplicateCheck?: string;
}

/**
 * Replay a cached barrier as rows marked `replayed`. Fresh rows are used when
 * present; legacy findings still get named rows with absent observations,
 * never a guessed zero or model.
 */
export function replayedPlanChildDurations(
  source: PlanInvestigationTimingSource,
): PlanChildDuration[] {
  if (Array.isArray(source.childDurations)) {
    return source.childDurations.map((row) => ({ ...row, replayed: true }));
  }
  const rows: PlanChildDuration[] = source.findings.map((finding) => ({
    name: finding.name,
    kind: "investigation",
    replayed: true,
    ...(reportedPlanDuration(finding.durationMs) === undefined
      ? {}
      : { durationMs: reportedPlanDuration(finding.durationMs) as number }),
    ...(reportedPlanModel(finding.model) === undefined
      ? {}
      : { model: reportedPlanModel(finding.model) as string }),
  }));
  const hasDuplicate =
    source.duplicateRisk !== undefined ||
    source.duplicateCheck === "ran" ||
    source.duplicateCheck === "failed" ||
    reportedPlanDuration(source.duplicateRiskDurationMs) !== undefined ||
    reportedPlanModel(source.duplicateRiskModel) !== undefined;
  if (hasDuplicate) {
    rows.unshift({
      name: "plan-duplicate-risk",
      kind: "investigation",
      replayed: true,
      ...(reportedPlanDuration(source.duplicateRiskDurationMs) === undefined
        ? {}
        : {
            durationMs: reportedPlanDuration(source.duplicateRiskDurationMs) as number,
          }),
      ...(reportedPlanModel(source.duplicateRiskModel) === undefined
        ? {}
        : { model: reportedPlanModel(source.duplicateRiskModel) as string }),
    });
  }
  return rows;
}

/** The cache guard's value checks for one persisted row. */
export function isPlanChildDurationShape(x: Record<string, unknown>): boolean {
  const optionalNumber = (v: unknown) =>
    v === undefined || (typeof v === "number" && Number.isFinite(v) && v >= 0);
  return (
    typeof x.name === "string" &&
    (x.kind === "investigation" || x.kind === "gap-gate") &&
    optionalNumber(x.durationMs) &&
    (x.model === undefined || typeof x.model === "string") &&
    (x.round === undefined ||
      (typeof x.round === "number" && Number.isSafeInteger(x.round) && x.round > 0)) &&
    (x.retry === undefined || typeof x.retry === "boolean") &&
    (x.replayed === undefined || typeof x.replayed === "boolean")
  );
}
