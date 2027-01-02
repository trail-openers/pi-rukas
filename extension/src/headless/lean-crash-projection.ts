/**
 * headless/lean-crash-projection — what a run answers with when it died, read
 * from the record its engine writes.
 *
 * The projections (`supervise.ts`'s private one and `ensure-result.ts`'s
 * `projectFromStateFiles`, which `wedgedRun` inherits) delegate here rather
 * than each holding a near-copy. The classic driver is deleted, so the lean
 * record under `.pi/lean-state/` is the only record a run writes and the only
 * record a projection reads.
 *
 * Three facts, one per arm:
 *
 *   - a legacy `.pi/work-state/<issue>.json` for this issue → `crashed` at 30
 *     naming the classic file to remove and the lean call to re-run: a legacy
 *     record is never resumed and never projected as a verdict, because no
 *     engine alive reads it. This is the same refusal the engine's own start
 *     makes (`lean/legacy-work-state.ts`) — a run that reached this arm died
 *     before the engine could answer, and the operator's fix is the same;
 *   - a lean record → this module's lean arms: a terminal run answers with its
 *     own code (0 / 10 / 11 through `leanIssueResult`), and a non-terminal one
 *     — the write-ahead a kill leaves — is `crashed` at 30. An unreadable
 *     record (garbage JSON, or a record `assertRunFile` refuses) is the same
 *     answer as a non-terminal one: `loadRun` throwing is evidence a run
 *     existed, never evidence none did, so it must not collapse into
 *     `not-started`;
 *   - neither record → the published answer — `not-started`, exit 30, NO
 *     `driver` key (the key says which engine ran, and on this arm nothing
 *     says one did).
 *
 * Absence on the classic side is the same errno pair the lean side uses, and
 * the refusal module decides it; a file for ANOTHER issue is never asked about.
 */

import { eachText, publicWords } from "../lean-public-words.ts";
import { legacyWorkStateExists, legacyWorkStateRefusalMessage } from "../lean/legacy-work-state.ts";
import { exitCodeFor } from "../lean/machine.ts";
import { leanStateFile, loadRun } from "../lean/state-store.ts";
import { type Step, isTerminal } from "../lean/state.ts";
import { cycleActivity } from "./cycle-activity.ts";
import { EXIT } from "./exit-code.ts";
import type { ResultFailure } from "./failure.ts";
import { type IssueResult, notStartedResult } from "./result.ts";
import { leanIssueResult } from "./work-lean-result.ts";

/** One issue's answer, as the projection of a run that produced no document. */
export interface Projection {
  issue: number;
  /** A state file a person inspects. Not a host contract, like `issues[].stateFile`. */
  stateFile: string;
  entry: IssueResult;
}

/** Why this issue is a crash, as the host's typed field. */
function crashedFailure(message: string): ResultFailure {
  return { kind: "crashed", message };
}

/**
 * The crash entry for a lean issue whose record says the run never terminalized
 * — a non-terminal `run.state`, or a record the loader refused to read.
 *
 * Built outside `leanIssueResult` deliberately: `leanStatus` there throws on any
 * state outside the three terminal ones, because a projection of an ANSWERED run
 * has no honest status to give a run that never answered. This is the arm that
 * does have one — `not-started` is the status of an issue nothing ran, a crash is
 * a different fact — so it composes `notStartedResult` with `crashed`/30 instead
 * of asking the answered-run projection to invent a fourth status.
 */
function leanCrashEntry(
  issue: number,
  stateFile: string,
  message: string,
  steps?: readonly Step[],
): IssueResult {
  const entry: IssueResult = {
    ...notStartedResult(issue, stateFile, EXIT.crash),
    driver: "lean",
    failure: crashedFailure(message),
  };
  if (steps !== undefined) {
    const activity = cycleActivity(steps);
    if (activity.roundsPerStep !== undefined) entry.roundsPerStep = activity.roundsPerStep;
    if (activity.mostFrequentFailingCheck !== undefined)
      entry.mostFrequentFailingCheck = activity.mostFrequentFailingCheck;
  }
  return entry;
}

/**
 * Project one issue from the record its engine wrote.
 *
 * The only record a live engine writes is the lean one, so the record decides
 * everything this function says; the sole field read off anything else is the
 * legacy classic file's existence, which is an operator leftover rather than a
 * second engine's answer.
 */
export async function projectIssueFromRecords(
  repoRoot: string,
  issue: number,
): Promise<Projection> {
  const leanFile = leanStateFile(repoRoot, issue);
  // `loadRun` returns undefined only when the file is not there at all. Anything
  // it throws — garbage JSON, a schema violation, an unreadable path — is a record
  // that EXISTS, so the two answers are kept apart here and nowhere else.
  let lean: ReturnType<typeof loadRun> | "unreadable";
  try {
    lean = loadRun(repoRoot, issue);
  } catch {
    lean = "unreadable";
  }

  // The upgrade refusal, before the lean record is consulted: two records for
  // one issue number mean a verdict about this run could be read off the wrong
  // file, and only the operator can clear it. The message is the engine's own.
  if (legacyWorkStateExists(repoRoot, issue)) {
    return {
      issue,
      stateFile: leanFile,
      entry: leanCrashEntry(issue, leanFile, legacyWorkStateRefusalMessage(repoRoot, issue)),
    };
  }
  if (lean === "unreadable") {
    return {
      issue,
      stateFile: leanFile,
      entry: leanCrashEntry(
        issue,
        leanFile,
        `the lean run record ${leanFile} cannot be read; the run is reported crashed`,
      ),
    };
  }
  if (lean === undefined) {
    return { issue, stateFile: leanFile, entry: notStartedResult(issue, leanFile, EXIT.crash) };
  }
  if (isTerminal(lean.state)) {
    const code = exitCodeFor(lean.state);
    return {
      issue,
      stateFile: leanFile,
      entry: leanIssueResult(lean, code, repoRoot),
    };
  }
  const steps = eachText(lean.steps, (text) => publicWords(text, repoRoot));
  return {
    issue,
    stateFile: leanFile,
    entry: leanCrashEntry(
      issue,
      leanFile,
      `the lean run ended in ${lean.state} without a terminal verdict; the run is reported crashed`,
      steps,
    ),
  };
}

/** Project a set of issues, each from its own engine's record. */
export async function projectIssuesFromRecords(
  repoRoot: string,
  issues: readonly number[],
): Promise<IssueResult[]> {
  const out: IssueResult[] = [];
  for (const issue of issues) {
    out.push((await projectIssueFromRecords(repoRoot, issue)).entry);
  }
  return out;
}
