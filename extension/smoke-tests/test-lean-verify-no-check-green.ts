#!/usr/bin/env bun
/**
 * lean/verify — a gate with no executed check is never green.
 *
 * Every case runs the step through the real fixture (lib/lean-verify-fixture.ts) with the project roster
 * switched off, so nothing but the project's tiers and the spec's command criteria can judge the head.
 *
 *   (a) no tier configured, no command criterion  -> not green: nothing ran, and the reason says so
 *   (b) the only tier red at head and at base, its names excused -> not green: nothing judged the head
 *   (c) a passing tier, roster off                 -> still green: a check ran and passed
 *   (d) a roster whose head report names no test, no tier -> handed back: the roster builder refuses that
 *       report end-to-end, so verify never sees a roster that passed nothing
 *   (e) a roster whose head tests ALL fail, the same failures at base (excused), no tier -> not green: no
 *       test passed, so nothing judged the head
 */

import { PASS_TIER, runVerify } from "./lib/lean-verify-fixture.ts";
import { pytestFailTier } from "./lib/lean-verify-tiers.ts";

/** A JUnit report that names no test: the suite ran, and nothing in it passed. */
const EMPTY_REPORT =
  '<?xml version="1.0"?><testsuites><testsuite name="x" tests="0" failures="0" errors="0"></testsuite></testsuites>';

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// (a) Nothing configured and no `command` criterion: the step has no check to report green.
{
  const r = await runVerify({ issue: 301, noCommand: true, implement: true, rosterOff: true });
  assert(
    r.outcome?.kind !== "green",
    `(a) a run where no check ran is not green (got ${r.outcome?.kind ?? "throw"})`,
  );
  assert(
    (r.threw?.message ?? r.outcome?.reason ?? "").includes("no check ran"),
    `(a) the verdict says no check ran (${(r.threw?.message ?? r.outcome?.reason ?? "").slice(0, 160)})`,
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
    `(b) an excused-only tier run is not green (got ${r.outcome?.kind ?? "throw"}; ${(r.outcome?.reason ?? "").slice(0, 120)})`,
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

// (d) Pins the roster builder's refusal of a report that names no test, observed through verifyOutcome: the
// step hands back, and never reaches a green on a roster nothing passed in.
{
  const r = await runVerify({
    issue: 304,
    noCommand: true,
    implement: true,
    roster: {
      files: ["tests/test-base.sh"],
      headReportXml: EMPTY_REPORT,
      baseReportXml: EMPTY_REPORT,
    },
  });
  assert(
    r.outcome?.kind !== "green",
    `(d) a roster that passed nothing, with no tier, is not green (got ${r.outcome?.kind ?? "throw"}; ${(r.threw?.message ?? r.outcome?.reason ?? "").slice(0, 160)})`,
  );
  assert(
    /no check ran|named no test/.test(r.threw?.message ?? r.outcome?.reason ?? ""),
    `(d) the handback says nothing passed (${(r.threw?.message ?? r.outcome?.reason ?? "").slice(0, 160)})`,
  );
}

// (e) Every head test fails, and the base fails the same ones: the builder accepts the roster (nothing is
// newly failing), so only the passed-test requirement stops a green with no tier and no criterion.
{
  const FAILING_REPORT =
    '<?xml version="1.0"?><testsuites><testsuite name="x" tests="1" failures="1"><testcase classname="tests.test_base" name="test_a"><failure message="boom"/></testcase></testsuite></testsuites>';
  const r = await runVerify({
    issue: 305,
    noCommand: true,
    implement: true,
    roster: {
      files: ["tests/test-base.sh"],
      headReportXml: FAILING_REPORT,
      baseReportXml: FAILING_REPORT,
    },
  });
  assert(
    r.outcome?.kind !== "green",
    `(e) a roster whose every head test fails is not green (got ${r.outcome?.kind ?? "throw"}; ${(r.threw?.message ?? r.outcome?.reason ?? "").slice(0, 160)})`,
  );
  assert(
    /no check passed|no check ran/.test(r.threw?.message ?? r.outcome?.reason ?? ""),
    `(e) the handback says no check passed (${(r.threw?.message ?? r.outcome?.reason ?? "").slice(0, 160)})`,
  );
}

if (exit !== 0) process.exit(exit);
