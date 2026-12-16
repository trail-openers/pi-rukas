/**
 * lean/legacy-work-state — the upgrade rule the classic driver's deletion leaves
 * behind (the operator's upgrade path).
 *
 * The classic engine persisted its cycle under `.pi/work-state/<issue>.json`;
 * the lean engine persists under `.pi/lean-state/`. An operator who upgrades
 * with an unfinished classic cycle on disk has a file nothing resumes: a silent
 * resume would hand the host a verdict no live engine wrote, and a silent
 * ignore would let one issue number carry two records with two answers. So a
 * lean run whose issue has a legacy file REFUSES — naming the file to remove
 * and the lean call form, and nothing else — and a legacy file for a DIFFERENT
 * issue is ignored: the other issue's leftover is nobody's verdict about this run.
 *
 * "A file exists" is decided by errno, the same pair `loadRun` applies to the
 * lean record: `ENOENT`/`ENOTDIR` are absence; every other read failure
 * (`EISDIR`, `EACCES`, garbage bytes, I/O) means something wrote those bytes,
 * and the loud refusal is the safe answer for bytes nobody can interpret.
 *
 * One judge, one module: the engine's start (`engine.ts`) and the crash
 * projection's collision arm (`headless/lean-crash-projection.ts`) both ask
 * here, so the refusal a run answers and the refusal a dead run is projected
 * with cannot drift apart.
 */

import { readFileSync } from "node:fs";
import { EXIT } from "../headless/exit-code.ts";
import { workStateFile } from "../workflow-state.ts";

/** The refusal's exit code — the same 40 every other start mistake earns. */
export const LEGACY_WORK_STATE_EXIT = EXIT.refused;

/** The refused start, in the shape the engine's own `ended()` answers with. */
export interface LegacyWorkStateRefusal {
  code: number;
  reason: string;
  /** The state the record is ended in: the run answered, it just refused. */
  state: "handed-back";
}

/** Why the record is a refusal, in the host's words: the file, the call, nothing else. */
export function legacyWorkStateRefusalMessage(repoRoot: string, issue: number): string {
  const file = workStateFile(repoRoot, issue);
  return (
    `a legacy classic state file exists for issue ${String(issue)}: ${file}. ` +
    `Nothing resumes it — remove ${file}, then run /work ${String(issue)}`
  );
}

/**
 * Does this issue have a legacy classic record?
 *
 * `readFileSync` swallows nothing, so the absence codes are named here rather
 * than inferred from a throw: `ENOENT` (nothing at the path) and `ENOTDIR` (a
 * parent turned out to be a regular file) are the same absence pair `loadRun`
 * returns `undefined` for; any other failure says bytes exist that nobody can
 * read. The check is synchronous because the engine's start runs it BEFORE
 * taking the issue lock: an `await` between the tool's launch and the lock
 * gives a kill queued at start one more tick than the pre-refusal start had,
 * and a kill that lands in that tick is recorded against the wrong step.
 */
export function legacyWorkStateExists(repoRoot: string, issue: number): boolean {
  try {
    readFileSync(workStateFile(repoRoot, issue), "utf8");
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

/**
 * The refusal one issue's legacy record earns, or `undefined` when the issue has
 * none. A legacy file for a DIFFERENT issue never reaches here: each run asks
 * only about its own issue.
 */
export function refuseLegacyWorkState(
  repoRoot: string,
  issue: number,
): LegacyWorkStateRefusal | undefined {
  if (!legacyWorkStateExists(repoRoot, issue)) return undefined;
  return {
    code: LEGACY_WORK_STATE_EXIT,
    reason: legacyWorkStateRefusalMessage(repoRoot, issue),
    state: "handed-back",
  };
}
