/** Reconcile durable proof disclosures across the review rounds in a lean step log. */
import { plain } from "./lean-derive-inert.ts";
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import {
  type DirectProvenFinding,
  type DirectUnprovenFinding,
  putUnprovenGroup,
  retireUnprovenRows,
  rowOf,
  unprovenDisclosure,
} from "./lean-direct-unproven.ts";
import type { Step } from "./lean/state.ts";

function sameCurrentFinding(a: DirectUnprovenFinding, b: DirectUnprovenFinding): boolean {
  // Legacy rows predate command. They may be excluded from the current renderer, but a known
  // different command or check text is never treated as the same finding.
  if (plain(a.claim) !== plain(b.claim) || plain(a.check) !== plain(b.check)) return false;
  if (a.command !== undefined && b.command !== undefined && plain(a.command) !== plain(b.command))
    return false;
  if (a.checkText !== undefined || b.checkText !== undefined) {
    if (a.checkText === undefined || b.checkText === undefined) return false;
    if (plain(a.checkText) !== plain(b.checkText)) return false;
  }
  return true;
}

function stepRows(step: Step): {
  recorded: readonly DirectUnprovenFinding[];
  proven: readonly DirectProvenFinding[];
} {
  // A decided outcome is authoritative. In particular, an empty array is a clearing tombstone;
  // stale write-ahead progress must not be read back after the retry has decided.
  if (step.outcome !== undefined)
    return {
      recorded: step.outcome.directUnproven ?? [],
      proven: step.outcome.directProven ?? [],
    };
  return {
    recorded: step.progress?.directUnproven ?? [],
    proven: step.progress?.directProven ?? [],
  };
}

/** The durable rows after all decided reviews and any unfinished review's saved progress. */
export function unprovenRowsFromLog(
  steps: readonly Step[],
  currentJudged: readonly Judged[] = [],
  currentRows: readonly DirectUnprovenFinding[] = [],
): DirectUnprovenFinding[] {
  let rows: DirectUnprovenFinding[] = [];
  for (const step of steps) {
    if (step.state !== "review") continue;
    const { recorded, proven } = stepRows(step);
    rows = retireUnprovenRows(rows, proven);
    if (recorded.length > 0) rows = putUnprovenGroup(rows, recorded);
  }
  // The ready-PR renderer draws the current review separately. Exclude its rows from earlier
  // history, using command/check identity so one command cannot hide another command's row.
  const current = [...currentJudged.map(rowOf), ...currentRows];
  rows = rows.filter((row) => !current.some((other) => sameCurrentFinding(row, other)));
  return rows;
}

/** The complete disclosure for a comment or printed result, or an empty string. A repair review
 * does not erase a finding an earlier review could not prove merely by staying silent; a later
 * proven verdict for the same finding retires it. The latest row for that identity is shown once. */
export function unprovenDisclosureFromLog(
  steps: readonly Step[],
  currentJudged: readonly Judged[] = [],
  currentRows: readonly DirectUnprovenFinding[] = [],
): string {
  return unprovenDisclosure(unprovenRowsFromLog(steps, currentJudged, currentRows));
}

const DISCLOSURE_HEADING = "Unproven review findings — these are NOT PROVEN";

/** Remove a previously stamped disclosure, so an older result cannot retain a second, stale copy. */
export function withoutUnprovenDisclosure(reason: string): string {
  const at = reason.lastIndexOf(`\n${DISCLOSURE_HEADING}`);
  if (at >= 0) return reason.slice(0, at).replace(/\n+$/, "");
  return reason.startsWith(DISCLOSURE_HEADING) ? "" : reason;
}

/** The text a reporting step withheld, if its newest report was refused by public hygiene. */
export function withheldReport(steps: readonly Step[]): string | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if ((step?.state === "handback" || step?.state === "decline") && step.outcome !== undefined)
      return step.outcome.withheld;
  }
  return undefined;
}

/** Add the disclosure to a terminal reason once, replacing any stamp an older runner wrote. */
export function withUnprovenDisclosure(reason: string, steps: readonly Step[]): string {
  const base = withoutUnprovenDisclosure(reason);
  // A withheld report is withheld as a whole. Never use the review rows to put its refused text
  // back through the result or status channel.
  if (withheldReport(steps) !== undefined) return base;
  const disclosure = unprovenDisclosureFromLog(steps);
  if (disclosure === "") return base;
  return base === "" ? disclosure : `${base}\n${disclosure}`;
}
