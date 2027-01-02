/** Reconcile durable proof disclosures across the review rounds in a lean step log. */
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import {
  type DirectProvenFinding,
  type DirectUnprovenFinding,
  provenRows,
  sameFindingIdentity,
  unprovenDisclosure,
} from "./lean-direct-unproven.ts";
import type { Step } from "./lean/state.ts";

const rowKey = (row: DirectUnprovenFinding): string =>
  JSON.stringify([row.severity, row.claim, row.check, row.why]);

function retire(rows: readonly DirectUnprovenFinding[], proven: readonly DirectProvenFinding[]) {
  return rows.filter((row) => !proven.some((p) => sameFindingIdentity(row, p)));
}

/** The complete disclosure for a comment or printed result, or an empty string. A repair review
 * does not erase a finding an earlier review could not prove merely by staying silent; a later
 * proven verdict for the same claim and check does retire it. Exact duplicate rows are shown once. */
export function unprovenDisclosureFromLog(
  steps: readonly Step[],
  currentJudged: readonly Judged[] = [],
): string {
  let rows: DirectUnprovenFinding[] = [];
  for (const step of steps) {
    if (step.state !== "review") continue;
    const proven = step.outcome?.directProven ?? step.progress?.directProven ?? [];
    rows = retire(rows, proven);
    const recorded = step.outcome?.directUnproven ?? step.progress?.directUnproven ?? [];
    for (const row of recorded) {
      // A proven verdict in the same step wins over a contradictory row.
      if (proven.some((p) => sameFindingIdentity(row, p))) continue;
      if (!rows.some((existing) => rowKey(existing) === rowKey(row))) rows.push(row);
    }
  }
  // `markReady` runs before the current review is appended to the step log, so it supplies the
  // current verdicts explicitly. Other projections read them from the durable review step.
  rows = retire(rows, provenRows(currentJudged));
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
  const base = withoutUnprovenDisclosure(reason);
  if (disclosure === "") return base;
  return `${base}\n${disclosure}`;
}
