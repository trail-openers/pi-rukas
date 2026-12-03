#!/usr/bin/env bun
/**
 * #2781 — `verify` runs the full tier when the roster's head run did not exit 0.
 *
 * The roster reads its verdicts from the JUnit report, so a run whose every test passed but whose
 * coverage floor failed is an accepted run that exited 1. A tier is judged by its exit status: the
 * same command is red. Skipping `full` there issues a green and a `verifiedHead` over a red gate.
 */
import { rmSync } from "node:fs";
import { outcomeProblem } from "../src/lean/state-outcome.ts";
import { projectRosterProblem, validatedProjectRoster } from "../src/lean/state-outcome-maps.ts";
import { ROOTS, runVerify } from "./lib/lean-verify-fixture.ts";
import { PASS_TIER } from "./lib/lean-verify-tiers.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const FILE = "tests/test-suite.sh";
const NAME = "tests/test-suite.sh::passes";
const COVERAGE = "FAIL Required test coverage of 80% not reached. Total coverage: 71.00%\n";

/** The project's command really is red as a tier: `false` is both the runner and `verify.full`. */
const floor = await runVerify({
  issue: 2781,
  implement: true,
  config: { fast: PASS_TIER, test: "sh {file}", roster: "false --junitxml {report} {dir}" },
  full: "false",
  suiteTier: "false",
  roster: { files: [FILE], headPassed: [NAME], basePassed: [NAME], headRunExitsOne: COVERAGE },
});
assert(
  floor.rosterHeadRuns === 1 && (floor.suiteTierRuns ?? 0) >= 1,
  `(coverage floor) the full tier ran (${String(floor.rosterHeadRuns)} roster head, ${String(floor.suiteTierRuns)} tier)`,
);
assert(
  floor.outcome?.kind !== "green" && floor.outcome?.verifiedHead === undefined,
  `(coverage floor) no green and no verifiedHead (got ${String(floor.outcome?.kind ?? floor.threw?.message)}: ${String(floor.outcome?.reason).slice(0, 120)})`,
);
const record = floor.outcome?.projectRoster;
assert(
  record !== undefined && record.fullSatisfied === undefined && record.headExit === 1,
  `(coverage floor) the record holds the exit and claims no skip (${JSON.stringify(record)})`,
);

// The same shape exiting 0 still skips, and the record holds the fact that licensed it.
const zero = await runVerify({
  issue: 2782,
  implement: true,
  config: { fast: PASS_TIER, test: "sh {file}", roster: "false --junitxml {report} {dir}" },
  full: "false",
  suiteTier: "false",
  roster: { files: [FILE], headPassed: [NAME], basePassed: [NAME] },
});
assert(
  zero.outcome?.kind === "green" &&
    zero.suiteTierRuns === 0 &&
    zero.outcome.projectRoster?.fullSatisfied === true &&
    zero.outcome.projectRoster.headExit === 0,
  `(exit 0) the tier is skipped on a recorded exit 0 (${String(zero.outcome?.kind)}, ${String(zero.suiteTierRuns)})`,
);

// Saved records: one written before the exit was recorded loads, and its claim is not carried.
const old = {
  baseSha: "1".repeat(40),
  files: [FILE],
  passed: [NAME],
  failed: [],
  baseFailed: [],
  total: 1,
  baseTotal: 0,
  baseSkipped: true,
  fullSatisfied: true,
};
assert(
  outcomeProblem({ kind: "green", projectRoster: old }, "verify") === undefined,
  "(saved) a record without the exit still loads",
);
const loaded = validatedProjectRoster(old);
assert(
  loaded !== undefined && loaded.total === 1 && loaded.fullSatisfied === undefined,
  "(saved) and its unproven claim is dropped, the rest kept",
);
assert(
  validatedProjectRoster({ ...old, headExit: 1 })?.fullSatisfied === undefined,
  "(saved) a claim beside a non-zero exit is dropped",
);
const kept = validatedProjectRoster({ ...old, headExit: 0 });
assert(
  kept?.fullSatisfied === true && kept.headExit === 0,
  "(saved) a claim beside exit 0 survives loading",
);
for (const headExit of ["0", null, 0.5])
  assert(
    projectRosterProblem({ ...old, headExit }) !== undefined,
    `(saved) headExit ${JSON.stringify(headExit)} is refused`,
  );

for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
process.exit(exit);
