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

export type LeanRunOpts = {
  headless?: boolean;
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
};
