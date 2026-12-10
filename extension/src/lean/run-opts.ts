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
import type { LeanRun } from "./state.ts";
import type { SpecIntake } from "./spec-intake-switch.ts";

/**
 * The run fields a caller may seed a first run with — all optional, since the engine ships a default for each
 * and a caller that brings nothing still starts a run. The base pair is included and is written together: the
 * ref is the only record of WHERE the sha was read from, so a seed cannot carry one without the other.
 *
 * Declared here, beside the options a start brings, so the verb's options and the engine's seed are one shape
 * and neither imports the other. `lean/seed-base.ts` re-exports it beside the base pair's own helpers.
 */
export type SeedFields = Partial<
  Pick<
    LeanRun,
    "version" | "models" | "baseSha" | "baseRef" | "branch" | "callerMerge" | "unprepared" | "callerVerify"
  >
>;

export type LeanRunOpts = {
  headless?: boolean;
  callerMerge?: CallerMerge;
  unprepared?: Unprepared;
  callerVerify?: CallerVerify;
  specIntake?: SpecIntake;
  /**
   * Fields a brand-new run starts with; of a resumed one only `callerMerge: "never"` counts. See
   * `SeedFields` — the base pair is written together or not at all.
  /**
   * Run the whole run without the project-test roster, the way the release before it ran: `ready`
   * asks nothing of `verify.roster` and `verify` builds none. Test-only — the specify goldens record
   * runs from that release, whose shell runner writes no JUnit report and whose `ready` never asked.
   */
  noRoster?: boolean;
};
