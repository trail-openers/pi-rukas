/**
 * lean/run-opts — what one run is started with besides its issue.
 *
 * Its own leaf because the two `noRoster` seams sit on opposite sides of a file at the per-file
 * size cap: `command.ts` declares the option and routes it, while the `ready` rule it relaxes lives
 * in `ready-setup.ts` and the roster it skips is run by `verify.ts`. Kept beside
 * the entry point it would only grow that file.
 */
import type { CallerMerge } from "../lean-caller-merge.ts";
import type { CallerVerify } from "../lean-caller-verify.ts";
import type { Unprepared } from "../lean-unprepared.ts";
import type { SpecIntake } from "./spec-intake-switch.ts";
import type { LeanRun } from "./state.ts";

/**
 * The run fields a caller may seed a first run with — all optional, since the engine ships a default for each.
 * The base pair is included and is written together: the ref is the only record of WHERE the sha came from.
 */
export type SeedFields = Partial<
  Pick<
    LeanRun,
    | "version"
    | "models"
    | "baseSha"
    | "baseRef"
    | "callerBase"
    | "branch"
    | "callerMerge"
    | "unprepared"
    | "callerVerify"
  >
>;

export type LeanRunOpts = {
  headless?: boolean;
  /**
   * `--base <branch>`: the run stacks on this branch instead of the default one. It seeds from the
   * FETCHED `origin/<branch>` only — a local branch of the same name is refused as the stale-base
   * defect `lean/seed.ts` exists to remove — and a branch the remote does not hold refuses the start
   * before any work, naming it. The run's PR is opened against it, and its review measures against it.
   * Read from the value, never the environment, so one run's base cannot arm the next run in the same host.
   */
  base?: string;
  callerMerge?: CallerMerge;
  unprepared?: Unprepared;
  callerVerify?: CallerVerify;
  specIntake?: SpecIntake;
  /**
   * Run the whole run without the project-test roster, the way the release before it ran: `ready`
   * asks nothing of `verify.roster` and `verify` builds none. Test-only — the specify goldens record
   * runs from that release, whose shell runner writes no JUnit report and whose `ready` never asked.
   */
  noRoster?: boolean;
  /**
   * `--restart`: a finished record gives way to a new attempt instead of replaying its own verdict.
   * Only a TERMINAL record (the engine reached `landed` / `handed-back` / `not-ready`) is superseded —
   * the fresh run re-derives the spec and cuts the branch the same way a first run does. A NON-terminal
   * record (a run still in flight, or one a crash left mid-step) is refused: restarting it would discard
   * work the log still owes, and resuming without the flag is the way back into it. Read from the value,
   * never the environment, so one run's `--restart` cannot arm the next run in the same host.
   */
  restart?: boolean;
};
