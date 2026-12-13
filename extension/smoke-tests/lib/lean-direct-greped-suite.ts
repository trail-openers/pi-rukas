/**
 * lib/lean-direct-greped-suite — the project suite whose own tests read the SOURCE the child writes.
 *
 * A row whose red must be a fact about the work cannot script it, and a leg stub cannot answer a row about
 * the gate's WALL or about a roster switched off: a stubbed leg never notices a clock
 * (`lean-direct-gate-wall.ts` reads the run's `now`), and a row whose red came from an answer could state a
 * verdict the tree contradicts. So these rows give the project a suite that reads the source — green while
 * the marker is absent, red while it stands — and ask nothing of the stub at all. The harness's
 * `lib/lean-direct-suite.ts` runner already runs every `tests/*_test.ts` as a shell script and reports each
 * one's exit; this supplies the test script and the source it reads.
 *
 * The source is planted at the BASE COMMIT and the test is the script that greps it for the marker. So the
 * build attempt's write is what makes the project's tests red, and a repair that drops the marker makes
 * them green again — at the head and at the base checkout alike, because both trees carry the same scripts.
 * A row's red is therefore a property of the bytes, which is the only way a wall row can be honest: the
 * clock cuts a run nobody scripted, over a suite that was genuinely failing.
 */
import { PROJECT_SUITE } from "./lean-direct-rows.ts";

/** The marker the project's own test looks for, and the source file it reads. */
export const MARKER = "BROKEN";
export const SOURCE = "src/retry.ts";
/** The one line the project's tests are about; the child's turns rewrite this file. */
const CODE = "export const retry = () => 2;";
/** The base commit's own source: no marker, so the base commit's suite is green. */
export const BASE_SOURCE = `${CODE}\n`;
/** What the build attempt leaves: the marker, standing where the project's test will find it. */
export const BROKEN = { [SOURCE]: `${CODE} // ${MARKER}\n` };
/** What a repair leaves: the same file with the marker gone. */
export const REPAIRED = { [SOURCE]: `${CODE}\n` };

/** The project's verify config: both tiers and the roster go through the tree's own runner.
 *  `verify.roster` is named because the roster command the gate DERIVES from `verify.test` is the one a
 *  `sh` runner cannot answer — the derived form puts pytest's `--junitxml` on the end, and a shell script
 *  writes no such report. Naming the project's own report-writing command is what a shell-runner project
 *  does, and `rosterStartProblem` requires it of one. */
export const GREPED_SUITE = {
  ...PROJECT_SUITE,
  fast: "./run-all.sh",
  full: "./run-all.sh",
  roster: "bash ./run-all.sh {dir} {report}",
};

/** The test script the base commit carries: it greps the child's source for the marker. */
export const MARKER_TEST: [string, string] = [
  "tests/marker_test.ts",
  [
    "#!/bin/sh",
    // A source the child never wrote has no marker in it: that is the base commit's own answer, and the
    // run's suite was green there.
    `[ -f ${SOURCE} ] || exit 0`,
    `grep -q ${MARKER} ${SOURCE} && exit 1`,
    "exit 0",
    "",
  ].join("\n"),
];

/** The base commit's files: the source, and the test that reads it. */
export const GREPED_BASE_FILES: Record<string, string> = {
  [SOURCE]: BASE_SOURCE,
  [MARKER_TEST[0]]: MARKER_TEST[1],
};
/** The paths among them that must be executable for the tier and the roster to start them. */
export const GREPED_BASE_EXECUTABLE: string[] = [MARKER_TEST[0]];
