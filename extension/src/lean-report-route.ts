/**
 * lean-report-route — the reading that says a `handback` entry is the engine's own route into the
 * reporting step, when a clock or a kill stopped a working step over a published head.
 *
 * The fold in `lean/resume.ts` refuses a log it cannot replay through the transition table.
 * The routing is the one move the runner makes that the table does not route, so the fold asks
 * this module instead of keeping the shape in its own file. Nothing here starts work or writes a
 * record; it only judges a log.
 */
import { handbackHeads } from "./lean/handback-heads.ts";
import { REPORT_STATES, type Step } from "./lean/state.ts";

/**
 * Is this `handback` entry the engine's route into the report, rather than an invented visit?
 *
 * The conditions are read off the WALK and the log, never off the entry being judged: the log
 * ends on the report entry, it is the run's only one, and the newest DECIDED work step before it
 * is a `publish` whose head `handbackHeads` names — the pair the routing acts on.
 */
export function isReportRoute(log: Step[]): boolean {
  const last = log[log.length - 1] as Step | undefined;
  if (last?.state !== "handback") return false;
  // One report entry only: a second is a step the walk took on its own and is judged at the
  // move, not here.
  if (log.slice(0, -1).some((s) => s.state === "handback")) return false;
  // The routing's record ends on the report's WRITE-AHEAD: the visit the route wrote, carrying
  // no verdict, because the verdict is the terminal result the run ends on rather than a second
  // entry. So the step that decides this record's shape is the newest work step BEFORE that entry.
  const body = last.outcome === undefined ? log.slice(0, -1) : log;
  const newestWork = [...body]
    .reverse()
    .find(
      (s) => s.outcome !== undefined && !(REPORT_STATES as readonly string[]).includes(s.state),
    );
  return newestWork?.state === "publish" && handbackHeads(body).applies;
}
