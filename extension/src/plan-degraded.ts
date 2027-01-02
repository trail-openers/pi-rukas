/** Operator-facing degraded-angle rows and their optional dispatch usage. */
import type { AngleFindings } from "./plan-findings.ts";
import { PLAN_CUT_SHORT_FAILURE, angleDegraded, angleFailureDetail } from "./plan-findings.ts";
import type { DispatchResult } from "./types.ts";

export interface DegradedAngle {
  name: string;
  detail: string;
  turns?: number;
  toolCalls?: number;
  cost?: number;
}

/** The generic delivery marker; callers that need the child-reporting shape use angleDegraded. */
export function isNonDeliveredFinding(f: Pick<AngleFindings, "delivered">): boolean {
  return f.delivered === false;
}

/** The child-reporting degraded shape eligible for the one-shot re-ask. */
export function isDegradedFinding(f: {
  ok?: boolean;
  delivered?: false;
  failure?: string;
}): boolean {
  return f.ok !== true && angleDegraded(f);
}

function usageFigures(
  r: DispatchResult | undefined,
  f: AngleFindings,
): Pick<DegradedAngle, "turns" | "toolCalls" | "cost"> {
  // A cache replay has no DispatchResult map, but the barrier may have stored
  // the figures on the finding itself. Prefer fresh result figures and fill
  // any missing fields from that record; absent figures remain unknown.
  const usage = {
    turns: r?.usage?.turns ?? f.usage?.turns,
    toolCalls: r?.usage?.toolCalls ?? f.usage?.toolCalls,
    cost: r?.usage?.cost ?? f.usage?.cost,
  };
  const finite = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  return {
    ...(usage && finite(usage.turns) ? { turns: usage.turns } : {}),
    ...(usage && finite(usage.toolCalls) ? { toolCalls: usage.toolCalls } : {}),
    ...(usage && finite(usage.cost) ? { cost: usage.cost } : {}),
  };
}

function row(f: AngleFindings, detail: string, result: DispatchResult | undefined): DegradedAngle {
  return { name: f.name, detail, ...usageFigures(result, f) };
}

/**
 * Build the report channel for actual degraded findings from the finding and,
 * when available, its fresh dispatch result. NEVER CLAIM filtering is a separate
 * disclosure channel: an angle emptied after delivery is not degraded.
 */
export function degradedRows(
  findings: readonly AngleFindings[],
  results: ReadonlyMap<string, DispatchResult | undefined> = new Map(),
  // Retained for callers that already carry the separate NEVER CLAIM channel.
  _neverClaimDisclosure: readonly string[] = [],
): DegradedAngle[] {
  const rows: DegradedAngle[] = [];
  for (const f of findings) {
    if (angleDegraded(f)) {
      rows.push(row(f, angleFailureDetail(f), results.get(f.name)));
    }
  }
  return rows;
}

/** Project the two operator disclosure channels once for every result consumer. */
export function failedRows(findings: readonly AngleFindings[]): { name: string; detail: string }[] {
  return findings
    .filter((f) => !f.ok || f.failure === PLAN_CUT_SHORT_FAILURE)
    .map((f) => ({ name: f.name, detail: angleFailureDetail(f) }));
}

export function planAngleDisclosure(
  barrier: { degradedAngles?: DegradedAngle[] },
  findings: readonly AngleFindings[],
  neverClaimDisclosure: readonly string[],
) {
  const derived = degradedRows(findings, undefined, neverClaimDisclosure);
  const stored = new Map((barrier.degradedAngles ?? []).map((a) => [a.name, a]));
  const degradedAngles = derived.map((a) => {
    const previous = stored.get(a.name);
    if (!previous) return a;
    return {
      ...a,
      ...previous,
      turns: previous.turns ?? a.turns,
      toolCalls: previous.toolCalls ?? a.toolCalls,
      cost: previous.cost ?? a.cost,
    };
  });
  return {
    failedAngles: failedRows(findings),
    degradedAngles: degradedAngles.length > 0 ? degradedAngles : undefined,
  };
}

/** One operator-readable line, with absent usage rendered explicitly. */
export function formatDegradedAngle(a: DegradedAngle): string {
  const finite = (value: number | undefined): value is number =>
    value !== undefined && Number.isFinite(value) && value >= 0;
  const cost = finite(a.cost) ? `$${a.cost.toFixed(4)}` : "unknown";
  return `${a.detail} — turns=${finite(a.turns) ? a.turns : "unknown"}; toolCalls=${finite(a.toolCalls) ? a.toolCalls : "unknown"}; cost=${cost}`;
}
