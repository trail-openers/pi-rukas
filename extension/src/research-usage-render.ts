/** Rendering shared by the research artifact and its provenance sidecar. */
import type { ResearchDispatchUsage, ResearchRunUsage, ResearchUsage } from "./research-types.ts";

export const RESEARCH_USAGE_CAVEAT = "Nested codemode usage is not counted until #1032 lands.";

function usageValues(usage: ResearchUsage): string {
  return [
    `input=${usage.input}`,
    `output=${usage.output}`,
    `cacheRead=${usage.cacheRead}`,
    `cacheWrite=${usage.cacheWrite}`,
    usage.cost === undefined ? "cost.total=unrecorded" : `cost.total=${usage.cost}`,
  ].join(" · ");
}

function dispatchName(dispatch: ResearchDispatchUsage): string {
  return `${dispatch.label}${dispatch.kind === "retrieve" ? "" : ` (${dispatch.kind})`}`;
}

/** Human-readable rows appended to the artifact's Run metrics section. */
export function usageArtifactRows(usage: ResearchRunUsage | undefined): string[] {
  if (!usage) return [];
  const rows = ["", "- **usage dispatches**: per-child transcript usage"];
  for (const dispatch of usage.dispatches) {
    const values = dispatch.usage ? ` · ${usageValues(dispatch.usage)}` : "";
    rows.push(`- **usage ${dispatchName(dispatch)}**: ${dispatch.status}${values}`);
  }
  const t = usage.totals;
  rows.push(
    `- **usage totals**: ${t.counted} counted · input=${t.input} · output=${t.output} · cacheRead=${t.cacheRead} · cacheWrite=${t.cacheWrite} · cost.total=${t.cost}${t.costIncomplete > 0 ? ` (known-cost subtotal; ${t.costIncomplete} partial dispatches missing cost)` : ""} · partial=${t.partial} · unknown=${t.unknown} excluded · not-started=${t.notStarted}`,
    `- **usage caveat**: ${RESEARCH_USAGE_CAVEAT}`,
  );
  return rows;
}

/** Machine-readable provenance mirror of the same usage facts. */
export function usageHeaderLines(usage: ResearchRunUsage | undefined): string[] {
  if (!usage) return [];
  const lines: string[] = [];
  for (const dispatch of usage.dispatches) {
    const values = dispatch.usage ? ` ${usageValues(dispatch.usage).replaceAll(" · ", " ")}` : "";
    lines.push(`usage.${dispatch.label}.${dispatch.kind}: status=${dispatch.status}${values}`);
  }
  const t = usage.totals;
  lines.push(
    `usage.total: counted=${t.counted} input=${t.input} output=${t.output} cacheRead=${t.cacheRead} cacheWrite=${t.cacheWrite} cost.total=${t.cost} partial=${t.partial} cost-incomplete=${t.costIncomplete} unknown=${t.unknown} excluded not-started=${t.notStarted}`,
    `usage.codemode: ${RESEARCH_USAGE_CAVEAT}`,
  );
  return lines;
}
