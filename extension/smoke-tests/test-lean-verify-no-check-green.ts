#!/usr/bin/env bun
/**
 * lean/verify — a gate with no executed check is never green.
 *
 * Every case runs the step through the real fixture (lib/lean-verify-fixture.ts). A hand-back is a
 * VerifyInfraError: the step refused to grade the work, so it is neither a green nor a red.
 *
 *   (a) no tier configured, no command criterion         -> handed back: "no check ran or passed"
 *   (b) the only tier red at head and at base, excused   -> handed back: "no check ran or passed"
 *   (c) a passing tier, roster off                       -> green
 *   (d) a roster whose head report names no test         -> handed back (the roster builder refuses it)
 *   (e) a roster whose every head test fails, same at base, no tier -> handed back: "no check ran or passed"
 *   (f) a roster whose every test fails, the only tier the `full` tier the roster satisfies -> handed back
 *   (g) a tier that flakes (red, then green on its re-run), roster off -> green: the flake is a passed check
 *   (h) a tier that flakes beside a roster that greens -> green, and the reason keeps the flake clause
 *   (F3, F3b) a `full` tier, flaky or spelled differently, beside a roster that passed nothing -> handed back
 *   (F1, N1) a `fast` flake or pass beside an all-red roster -> green (the rule is narrow to `full`)
 *   (N2) a `full` lint beside an all-red roster -> handed back (fails closed: `full` is the roster's suite)
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { VerifyInfraError } from "../src/lean/verify-types.ts";
import { PASS_TIER, runVerify } from "./lib/lean-verify-fixture.ts";
import { flakeTier, pytestFailTier } from "./lib/lean-verify-tiers.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** A JUnit report that names no test: the suite ran, and nothing in it passed. */
const EMPTY_REPORT =
  '<?xml version="1.0"?><testsuites><testsuite name="x" tests="0" failures="0" errors="0"></testsuite></testsuites>';
/** A JUnit report whose one test fails. */
const FAILING_REPORT =
  '<?xml version="1.0"?><testsuites><testsuite name="x" tests="1" failures="1"><testcase classname="tests.test_base" name="test_a"><failure message="boom"/></testcase></testsuite></testsuites>';
const FILE = "tests/test-suite.sh";
const NAME = "tests/test-suite.sh::passes";
/** The roster's suite command as the fixture spells it, and the `full` tier that is that same command. */
const RUNNER = "sh .lean-roster-suite.sh";
const ALL_RED = {
  files: [FILE],
  headPassed: [],
  headFailed: [NAME],
  basePassed: [],
  baseFailed: [NAME],
};

/** The hand-back's message, or the red/green reason when the step did not hand back. */
function textOf(r: { threw?: Error; outcome?: { reason?: string } }): string {
  return r.threw?.message ?? r.outcome?.reason ?? "";
}

/** The fixed text of the guard's hand-back, quoted as the code writes it. */
const NO_CHECK = "no check ran or passed";

// (a) Nothing configured and no `command` criterion: the step has no check to report green.
{
  const r = await runVerify({ issue: 301, noCommand: true, implement: true, rosterOff: true });
  assert(
    r.outcome?.kind !== "green",
    `(a) a run where no check ran is not green (got ${r.outcome?.kind ?? "throw"})`,
  );
  assert(
    r.threw instanceof VerifyInfraError,
    `(a) the hand-back is a VerifyInfraError (got ${String(r.threw)})`,
  );
  assert(
    textOf(r).includes("no check ran"),
    `(a) the hand-back says no check ran (${textOf(r).slice(0, 120)})`,
  );
}

// (b) The only tier is red at head and at base with the same names, so it is excused: nothing judged the head.
{
  const NAMES = [
    "FAILED tests/x_test.py::test_a - AssertionError",
    "FAILED tests/x_test.py::test_b - AssertionError",
  ];
  const r = await runVerify({
    issue: 302,
    implement: true,
    rosterOff: true,
    config: { fast: pytestFailTier("preexisting", NAMES) },
    headTierRedRuns: 2,
    baseRedContract: true,
    baseTierOutput: NAMES.join("\n"),
    headTierOutput: NAMES.join("\n"),
  } as never);
  assert(
    r.outcome?.kind !== "green",
    `(b) an excused-only tier run is not green (got ${r.outcome?.kind ?? "throw"})`,
  );
  assert(
    r.threw instanceof VerifyInfraError,
    `(b) the hand-back is a VerifyInfraError (got ${String(r.threw)})`,
  );
  assert(
    textOf(r).includes(NO_CHECK),
    `(b) the hand-back says exactly "${NO_CHECK}" (${textOf(r).slice(0, 120)})`,
  );
}

// (c) A tier that runs and passes is still green with the roster off.
{
  const r = await runVerify({
    issue: 303,
    implement: true,
    rosterOff: true,
    config: { fast: PASS_TIER },
  });
  assert(
    r.outcome?.kind === "green",
    `(c) a passing tier with the roster off is green (got ${r.outcome?.kind ?? r.threw?.message})`,
  );
}

// (d) Pins the roster builder's refusal of a report that names no test, observed through verifyOutcome.
{
  const r = await runVerify({
    issue: 304,
    noCommand: true,
    implement: true,
    roster: { files: [FILE], headReportXml: EMPTY_REPORT, baseReportXml: EMPTY_REPORT },
  });
  assert(
    r.outcome?.kind !== "green",
    `(d) a roster that named no test is not green (got ${r.outcome?.kind ?? "throw"})`,
  );
  assert(
    r.threw instanceof VerifyInfraError,
    `(d) the hand-back is a VerifyInfraError (got ${String(r.threw)})`,
  );
  assert(
    /named no test/.test(textOf(r)),
    `(d) the hand-back says the report named no test (${textOf(r).slice(0, 120)})`,
  );
}

// (e) Every head test fails and the base fails the same ones: the builder accepts the roster (nothing is newly
// failing), so only the passed-test requirement stops a green with no tier and no criterion.
{
  const r = await runVerify({
    issue: 305,
    noCommand: true,
    implement: true,
    roster: { files: [FILE], headReportXml: FAILING_REPORT, baseReportXml: FAILING_REPORT },
  });
  assert(
    r.outcome?.kind !== "green",
    `(e) a roster whose every head test fails is not green (got ${r.outcome?.kind ?? "throw"})`,
  );
  assert(
    r.threw instanceof VerifyInfraError,
    `(e) the hand-back is a VerifyInfraError (got ${String(r.threw)})`,
  );
  assert(
    textOf(r).includes(NO_CHECK),
    `(e) the hand-back says exactly "${NO_CHECK}" (${textOf(r).slice(0, 120)})`,
  );
}

// (f) The roster's every test fails at head and at base, and the only tier is the `full` tier that roster
// satisfies. The skip is no evidence of a pass: nothing passed, so nothing judged the head.
{
  const r = await runVerify({
    issue: 306,
    implement: true,
    config: { test: "sh {file}" },
    full: RUNNER,
    suiteTier: RUNNER,
    roster: ALL_RED,
  });
  assert(
    r.outcome?.kind !== "green",
    `(f) a full tier satisfied by an all-red roster is not green (got ${r.outcome?.kind ?? "throw"}; ${textOf(r).slice(0, 120)})`,
  );
  assert(
    r.threw instanceof VerifyInfraError,
    `(f) the hand-back is a VerifyInfraError (got ${String(r.threw)})`,
  );
  assert(
    textOf(r).includes(NO_CHECK),
    `(f) the hand-back says exactly "${NO_CHECK}" (${textOf(r).slice(0, 120)})`,
  );
}

// (g) A tier red on its first run and green on its re-run is a flake: a passed check, even with the roster off.
{
  const counter = path.join(mkdtempSync(path.join(tmpdir(), "lean-flake-g-")), "n");
  const r = await runVerify({
    issue: 307,
    implement: true,
    rosterOff: true,
    config: { fast: flakeTier("flk", counter) },
  });
  assert(
    r.outcome?.kind === "green",
    `(g) a flake with the roster off is green (got ${r.outcome?.kind ?? textOf(r)})`,
  );
}

// (h) A flake beside a roster that greens: the green stands, and its reason keeps the flake clause.
{
  const counter = path.join(mkdtempSync(path.join(tmpdir(), "lean-flake-h-")), "n");
  const r = await runVerify({
    issue: 308,
    implement: true,
    config: { fast: flakeTier("flk", counter), test: "sh {file}" },
    roster: { files: [FILE], headPassed: [NAME], basePassed: [NAME] },
  });
  assert(
    r.outcome?.kind === "green",
    `(h) a green roster beside a flake is green (got ${r.outcome?.kind ?? textOf(r)})`,
  );
  assert(
    /was red on its first run and green on the re-run/.test(r.outcome?.reason ?? ""),
    `(h) the green reason keeps the flake clause (${(r.outcome?.reason ?? "").slice(0, 160)})`,
  );
}

// F3: a `full` tier that flakes (red, then exit 0 on its re-run) beside a roster that passed nothing. The roster's
// suite read every test as failing, so the flake is no passed check. Hands back.
{
  const counter = path.join(mkdtempSync(path.join(tmpdir(), "lean-flake-f3-")), "n");
  const r = await runVerify({
    issue: 309,
    implement: true,
    config: { test: "sh {file}" },
    full: flakeTier("flk", counter),
    roster: ALL_RED,
  });
  assert(
    r.outcome?.kind !== "green",
    `(F3) a full-tier flake beside an all-red roster is not green (got ${r.outcome?.kind ?? "throw"}; ${textOf(r).slice(0, 120)})`,
  );
  assert(
    r.threw instanceof VerifyInfraError,
    `(F3) the hand-back is a VerifyInfraError (got ${String(r.threw)})`,
  );
  assert(
    textOf(r).includes(NO_CHECK),
    `(F3) the hand-back says exactly "${NO_CHECK}" (${textOf(r).slice(0, 120)})`,
  );
}

// F3b: a `full` tier spelled differently from the roster's suite (a shell wrapper), exiting 0 beside an all-red
// roster. Any spelling of the roster's suite is the same suite, so it hands back: no word matching decides this.
{
  const r = await runVerify({
    issue: 310,
    implement: true,
    config: { test: "sh {file}" },
    full: "sh -c 'exit 0'",
    suiteTier: RUNNER,
    roster: ALL_RED,
  });
  assert(
    r.outcome?.kind !== "green",
    `(F3b) a differently spelled full tier beside an all-red roster is not green (got ${r.outcome?.kind ?? "throw"}; ${textOf(r).slice(0, 120)})`,
  );
  assert(
    r.threw instanceof VerifyInfraError,
    `(F3b) the hand-back is a VerifyInfraError (got ${String(r.threw)})`,
  );
  assert(
    textOf(r).includes(NO_CHECK),
    `(F3b) the hand-back says exactly "${NO_CHECK}" (${textOf(r).slice(0, 120)})`,
  );
}

// F1: a `fast` tier that flakes beside an all-red roster is a passed check, as a `fast` pass is: the rule is narrow
// to `full` so that AC2 (a passing `fast` tier beside pre-existing failures) stays green.
{
  const counter = path.join(mkdtempSync(path.join(tmpdir(), "lean-flake-f1-")), "n");
  const r = await runVerify({
    issue: 311,
    implement: true,
    config: { fast: flakeTier("flk", counter), test: "sh {file}" },
    roster: ALL_RED,
  });
  assert(
    r.outcome?.kind === "green",
    `(F1) a fast flake beside an all-red roster is green (got ${r.outcome?.kind ?? textOf(r)})`,
  );
}

// N1: a `fast` tier that exits 0 beside an all-red roster is green: the rule does not reach `fast` passes.
{
  const r = await runVerify({
    issue: 312,
    implement: true,
    config: { fast: PASS_TIER, test: "sh {file}" },
    roster: ALL_RED,
  });
  assert(
    r.outcome?.kind === "green",
    `(N1) a fast pass beside an all-red roster is green (got ${r.outcome?.kind ?? textOf(r)})`,
  );
}

// N2: a `full` tier that is a lint (exits 0, runs no test) beside an all-red roster hands back. This fails closed
// by design: `full` is the suite the roster ran, so a `full` tier that passes beside a roster that passed nothing
// is never a check.
{
  const r = await runVerify({
    issue: 313,
    implement: true,
    config: { test: "sh {file}" },
    full: PASS_TIER,
    roster: ALL_RED,
  });
  assert(
    r.outcome?.kind !== "green",
    `(N2) a full lint beside an all-red roster is not green (got ${r.outcome?.kind ?? "throw"})`,
  );
  assert(
    r.threw instanceof VerifyInfraError,
    `(N2) the hand-back is a VerifyInfraError (got ${String(r.threw)})`,
  );
  assert(
    textOf(r).includes(NO_CHECK),
    `(N2) the hand-back says exactly "${NO_CHECK}" (${textOf(r).slice(0, 120)})`,
  );
}

if (exit !== 0) process.exit(exit);
