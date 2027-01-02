/** Read every review's durable unproven-finding disclosure from a lean step log. */
import { type DirectUnprovenFinding, unprovenDisclosure } from "./lean-direct-unproven.ts";
import type { Step } from "./lean/state.ts";

/** The complete disclosure for a comment or printed result, or an empty string. A repair review
 * does not erase a finding an earlier review could not prove; exact duplicate rows are shown once. */
export function unprovenDisclosureFromLog(steps: readonly Step[]): string {
  const rows: DirectUnprovenFinding[] = [];
  const seen = new Set<string>();
  for (const step of steps) {
    if (step.state !== "review") continue;
    const recorded = step.outcome?.directUnproven ?? step.progress?.directUnproven ?? [];
    for (const row of recorded) {
      const key = JSON.stringify([row.severity, row.claim, row.check, row.why]);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
    }
  }
  return unprovenDisclosure(rows);
}

const DISCLOSURE_HEADING = "Unproven review findings — these are NOT PROVEN";

/** Remove a previously stamped disclosure, so an older result cannot retain a second, stale copy. */
export function withoutUnprovenDisclosure(reason: string): string {
  const at = reason.lastIndexOf(`\n${DISCLOSURE_HEADING}`);
  if (at >= 0) return reason.slice(0, at).replace(/\n+$/, "");
  return reason.startsWith(DISCLOSURE_HEADING) ? "" : reason;
}

/** Add the disclosure to a terminal reason once, replacing any stamp an older runner wrote. */
export function withUnprovenDisclosure(reason: string, steps: readonly Step[]): string {
  const disclosure = unprovenDisclosureFromLog(steps);
  if (disclosure === "") return reason;
  if (
    reason.endsWith(disclosure) &&
    !reason.slice(0, -disclosure.length).includes(DISCLOSURE_HEADING)
  )
    return reason;
  return `${withoutUnprovenDisclosure(reason)}\n${disclosure}`;
}
