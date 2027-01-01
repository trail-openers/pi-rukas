/** Operator-facing degraded-angle rows and their optional dispatch usage. */
import type { AngleFindings } from "./plan-findings.ts";
import {
  PLAN_CUT_SHORT_FAILURE,
  PLAN_DEGRADED_FAILURE,
  angleDelivered,
  angleFailureDetail,
} from "./plan-findings.ts";
import type { DispatchResult } from "./types.ts";

export interface DegradedAngle {
  name: string;
  detail: string;
  turns?: number;
  toolCalls?: number;
  cost?: number;
}

/** Every barrier verdict that says no structured content was delivered. */
export function isNonDeliveredFinding(f: Pick<AngleFindings, "delivered">): boolean {
  return f.delivered === false;
}

/** The child-reporting degraded shape eligible for the one-shot re-ask. */
export function isDegradedFinding(f: Pick<AngleFindings, "delivered" | "failure">): boolean {
  return (
    isNonDeliveredFinding(f) && (f.failure === undefined || f.failure === PLAN_DEGRADED_FAILURE)
  );
}

function usageFigures(
  r: DispatchResult | undefined,
): Pick<DegradedAngle, "turns" | "toolCalls" | "cost"> {
  const usage = r?.usage;
  const finite = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  return {
    ...(usage && finite(usage.turns) ? { turns: usage.turns } : {}),
    ...(usage && finite(usage.toolCalls) ? { toolCalls: usage.toolCalls } : {}),
    ...(usage && finite(usage.cost) ? { cost: usage.cost } : {}),
  };
}

function row(f: AngleFindings, detail: string, result: DispatchResult | undefined): DegradedAngle {
  return { name: f.name, detail, ...usageFigures(result) };
}

/**
 * Build the report channel without adding usage to AngleFindings. A finding
 * emptied by NEVER CLAIM still delivered at the barrier; its absence of the
 * delivery marker plus its empty post-filter items is what distinguishes it.
 */
export function degradedRows(
  findings: readonly AngleFindings[],
  results: ReadonlyMap<string, DispatchResult | undefined> = new Map(),
  neverClaimDisclosure: readonly string[] = [],
): DegradedAngle[] {
  const rows: DegradedAngle[] = [];
  for (const f of findings) {
    if (isNonDeliveredFinding(f)) {
      rows.push(row(f, angleFailureDetail(f), results.get(f.name)));
      continue;
    }
    const emptiedByNeverClaim =
      angleDelivered(f) &&
      f.delivered === undefined &&
      f.ok &&
      f.toolUses.length === 0 &&
      neverClaimDisclosure.some((d) => d.includes(`angle "${f.name}"`));
    if (emptiedByNeverClaim) {
      rows.push(
        row(
          f,
          "NEVER CLAIM filter removed all structured items after this angle delivered",
          results.get(f.name),
        ),
      );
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
  const degradedAngles = derived.map((a) => stored.get(a.name) ?? a);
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
