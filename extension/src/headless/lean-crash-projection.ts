/**
 * headless/lean-crash-projection — what a run answers with when it died, read
 * from whichever record its engine actually writes (#2836).
 *
 * Both projections of a dead runner (`supervise.ts`'s private one and
 * `ensure-result.ts`'s `projectFromStateFiles`, which `wedgedRun` inherits) read
 * `.pi/work-state/`, because that is where the classic driver persists its
 * state. The lean engine writes `.pi/lean-state/` instead, so for a lean run
 * neither projection could read anything and both answered the `not-started`
 * fallback: a host driving `work` got "nothing started, exit 30" for a cycle that
 * had pushed a branch, opened a PR and been killed inside its fifth step. This
 * module is the second read, and the two call sites now delegate to it rather
 * than each holding a near-copy of the classic one.
 *
 * The engine is chosen PER ISSUE by which record exists, not per verb, because
 * the record is the evidence: a directory with no file says nothing happened,
 * and the only thing a projection may assert about a run is what its own file
 * says. Three facts, one per arm:
 *
 *   - a classic record and no lean record → the classic projection,
 *     byte-unchanged, `driver: "classic"`. A classic read that failed for any
 *     reason other than `ENOENT`/`ENOTDIR` counts as a record, and
 *     `ENOENT`/`ENOTDIR` are the absence codes (`readState` swallows the first
 *     itself, this module reads the second);
 *   - a lean record and no classic record → this module's arms: a terminal run
 *     answers with its own code (0 / 10 / 11 through `leanIssueResult`), and a
 *     non-terminal one — the write-ahead a kill leaves — is `crashed` at 30. An
 *     unreadable record (garbage JSON, or a record `assertRunFile` refuses) is
 *     the same answer as a non-terminal one: `loadRun` throwing is evidence a
 *     run existed, never evidence none did, so it must not collapse into
 *     `not-started`;
 *   - both records for one issue → `crashed` at 30 naming BOTH paths. Two
 *     engines wrote that issue number, and a projection that silently picks one
 *     reports a verdict about a run it did not read.
 *
 * With neither record the answer stays the published one — `not-started`, exit
 * 30, NO `driver` key (the key says which engine ran, and on this arm nothing
 * says one did) — and only the state file it names follows the engine the caller
 * was asked to run: `.pi/lean-state/<issue>.json` for the lean verb, the classic
 * path for the bridge. That is the one place the caller's engine is consulted at
 * all, and it is a courtesy path for a person to open, not a host contract.
 *
 * The asymmetry to read before comparing the two unreadable arms: an unreadable
 * CLASSIC record keeps its own pre-#2836 answer (`not-started`/30, because the
 * classic projection has never been able to say more about bytes it cannot
 * parse), while an unreadable LEAN record is `crashed`/30. The codes agree, so a
 * host's decision is the same either way; the divergence is the `status` word.
 * Absence is decided by errno on both sides: on the classic side by this
 * module's read (below), on the lean side by `loadRun`, and both read
 * `ENOENT`/`ENOTDIR` — nothing at the path, or a parent that is a file — as
 * "no record". Any other classic read failure is still a record, so a real
 * fault is projected rather than reported as a run that never started.
 * `test-headless-lean-crash-projection-unreadable.ts` pins the two answers side
 * by side, and `test-headless-runner-result-document.ts` pins the classic one
 * through the shipped wedge projection, so neither answer is ever changed by an
 * edit that means to move only the other one.
 */

import { exitCodeFor } from "../lean/machine.ts";
import { leanStateFile, loadRun } from "../lean/state-store.ts";
import { isTerminal } from "../lean/state.ts";
import { isTerminalState, readState, workStateFile } from "../workflow-state.ts";
import { EXIT, exitCodeForState } from "./exit-code.ts";
import type { ResultFailure } from "./failure.ts";
import { type IssueResult, notStartedResult, projectIssue } from "./result.ts";
import { leanIssueResult } from "./work-lean-result.ts";

/** Which engine the caller was asked to run. Decides only the no-record arm's path. */
export type ProjectionEngine = "classic" | "lean";

/** One issue's answer, as the projection of a run that produced no document. */
export interface Projection {
  issue: number;
  /** A state file a person inspects. Not a host contract, like `issues[].stateFile`. */
  stateFile: string;
  entry: IssueResult;
}

/** Both paths, in one sentence, in the order the host reads them. */
function bothPaths(classicFile: string, leanFile: string): string {
  return `both the classic record (${classicFile}) and the lean record (${leanFile}) exist for this issue and the run answered neither — the run is reported crashed`;
}

/** Why this issue is a crash, as the host's typed field. */
function crashedFailure(message: string): ResultFailure {
  return { kind: "crashed", message };
}

/**
 * Does a failed classic read mean there is no record at all?
 *
 * `ENOENT` (nothing at the path) and `ENOTDIR` (a parent turned out to be a
 * file) are absence, the same pair `loadRun` returns `undefined` for on the
 * lean side; every other errno says something went wrong while asking, which is
 * not an answer about existence — so it stays a record and gets the classic
 * arm's answer. `readState` itself only swallows `ENOENT`, so the `ENOTDIR`
 * half reaches this module as a throw.
 */
function isAbsenceCode(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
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
function leanCrashEntry(issue: number, stateFile: string, message: string): IssueResult {
  return {
    ...notStartedResult(issue, stateFile, EXIT.crash),
    driver: "lean",
    failure: crashedFailure(message),
  };
}

/**
 * Project one issue from whichever record its engine wrote.
 *
 * `engine` is the caller's verb, and it is used on one arm only: neither record
 * exists, where nothing can be read and the state file is the caller's word
 * about where to look. Every other arm reads the bytes.
 */
export async function projectIssueFromRecords(
  repoRoot: string,
  issue: number,
  engine: ProjectionEngine = "classic",
): Promise<Projection> {
  const classicFile = workStateFile(repoRoot, issue);
  const leanFile = leanStateFile(repoRoot, issue);
  // `readState` returns undefined only for `ENOENT`; a throw here would cost the
  // whole document, and ENOTDIR (`.pi/work-state` or the issue name itself sits
  // under a regular file, so there is no record to read) is as much an absence
  // as ENOENT — the same pair `loadRun` treats as absence on the lean side. Any
  // other failure (`EISDIR`, `EACCES`, garbage JSON, I/O) still counts as a
  // classic record: something wrote it, and it is projected by the classic arm,
  // which reports it `not-started` at 30 exactly as it always did. That word
  // differs from the unreadable-LEAN arm's `crashed`, and stays the classic
  // projection's own: pre-#2836 the classic arm could not say anything more about
  // bytes it could not parse, and this module's rule is that a projection reports
  // what its own file says. The code is 30 on both arms, so the host's action does
  // not depend on the word.
  let classicExists = true;
  let classicEntry: IssueResult | undefined;
  try {
    const state = await readState(repoRoot, issue);
    if (state === undefined) {
      classicExists = false;
    } else {
      classicEntry = {
        ...projectIssue(state, classicFile),
        exitCode: isTerminalState(state) ? exitCodeForState(state) : EXIT.crash,
      };
    }
  } catch (err) {
    classicExists = !isAbsenceCode(err);
  }
  // `loadRun` returns undefined only when the file is not there at all. Anything
  // it throws — garbage JSON, a schema violation, an unreadable path — is a record
  // that EXISTS, so the two answers are kept apart here and nowhere else.
  let lean: ReturnType<typeof loadRun> | "unreadable";
  try {
    lean = loadRun(repoRoot, issue);
  } catch {
    lean = "unreadable";
  }

  if (classicExists && lean !== undefined) {
    return {
      issue,
      stateFile: leanFile,
      entry: leanCrashEntry(issue, leanFile, bothPaths(classicFile, leanFile)),
    };
  }
  if (classicExists) {
    return {
      issue,
      stateFile: classicFile,
      entry: classicEntry ?? notStartedResult(issue, classicFile, EXIT.crash),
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
    const file = engine === "lean" ? leanFile : classicFile;
    return { issue, stateFile: file, entry: notStartedResult(issue, file, EXIT.crash) };
  }
  if (isTerminal(lean.state)) {
    const code = exitCodeFor(lean.state);
    return {
      issue,
      stateFile: leanFile,
      entry: leanIssueResult(lean, code, repoRoot),
    };
  }
  return {
    issue,
    stateFile: leanFile,
    entry: leanCrashEntry(
      issue,
      leanFile,
      `the lean run ended in ${lean.state} without a terminal verdict; the run is reported crashed`,
    ),
  };
}

/** Project a set of issues, each from its own engine's record. */
export async function projectIssuesFromRecords(
  repoRoot: string,
  issues: readonly number[],
  engine: ProjectionEngine = "classic",
): Promise<IssueResult[]> {
  const out: IssueResult[] = [];
  for (const issue of issues) {
    out.push((await projectIssueFromRecords(repoRoot, issue, engine)).entry);
  }
  return out;
}
