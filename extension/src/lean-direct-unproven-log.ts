/** Reconcile durable proof disclosures across the review rounds in a lean step log. */
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import {
  type DirectProvenFinding,
  type DirectUnprovenFinding,
  sameFindingIdentity,
  unprovenDisclosure,
} from "./lean-direct-unproven.ts";
import type { Step } from "./lean/state.ts";

function retire(rows: readonly DirectUnprovenFinding[], proven: readonly DirectProvenFinding[]) {
  return rows.filter((row) => !proven.some((p) => sameFindingIdentity(row, p)));
}

/** The latest verdict for a finding replaces its earlier disclosure, rather than printing history. */
function put(rows: readonly DirectUnprovenFinding[], row: DirectUnprovenFinding) {
  return [...rows.filter((existing) => !sameFindingIdentity(existing, row)), row];
}

/** The complete disclosure for a comment or printed result, or an empty string. A repair review
 * does not erase a finding an earlier review could not prove merely by staying silent; a later
 * proven verdict for the same claim and check does retire it. The latest row for that identity is shown once. */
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
      rows = put(rows, row);
    }
  }
  // `markReady` runs before the current review is appended to the step log, so it supplies the
  // current verdicts explicitly. Other projections read them from the durable review step.
  // `markReady` renders the current judged rows separately. Remove their earlier disclosures too,
  // including an unproven current row, so the PR does not print the same finding twice.
  rows = rows.filter((row) => !currentJudged.some((j) => sameFindingIdentity(row, j.finding)));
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
  const base = withoutUnprovenDisclosure(reason);
  // A withheld report is withheld as a whole. Never use the review rows to put its refused text
  // back through the result or status channel.
  const reported = [...steps]
    .reverse()
    .find((s) => (s.state === "handback" || s.state === "decline") && s.outcome !== undefined);
  if (reported?.outcome?.withheld !== undefined) return base;
  const disclosure = unprovenDisclosureFromLog(steps);
  if (disclosure === "") return base;
  return base === "" ? disclosure : `${base}\n${disclosure}`;
}
