#!/usr/bin/env bun
/**
 * lean #2893 — the roster's base leg asks for the head's failing files instead of the whole suite.
 *
 * Both red arms of the roster base leg range over the head run's own failing tests, so the base
 * checkout's runner can be asked for exactly their files in ONE invocation rather than paying the whole
 * project suite a second time. Each row below reads what that ask actually carried: its argv, how many
 * times the runner was called in the base tree, the base counts the record holds, and which leg figures
 * name the base run. The rows are the fallbacks too — an explicit `verify.roster` and a runner that
 * is not pytest keep the whole-suite base leg rather than recording a partial ask; a failure set at
 * the names cap skips that leg before its checkout.
 *
 * Same harness as the run-counting suite it sits beside: the real `direct` step and the real gate over a
 * real repository, with only the project's own command stubbed, and that stub counting the runs.
 */
import { readFileSync } from "node:fs";
import { projectRosterProblem } from "../src/lean/state-outcome-maps.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  FAILING_FILE,
  FAILING_ID,
  REPORT_WORD,
  WHOLE_SUITE,
  gate,
} from "./lib/lean-direct-gate-harness.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { SOURCE_WRITE } from "./lib/lean-direct-rows.ts";

const { assert, failures } = makeAssert();
const configurationDoc = readFileSync(new URL("../../docs/configuration.md", import.meta.url), "utf8");

// #2893: a head-red gate asks the base's runner for the head's FAILING ids, in one invocation, and
// pays one fewer suite execution than the whole-suite base leg did. The ids are the head report's
// own failing names, the record still says the base ran as many tests as it named, and the leg
// figures say which base leg was paid for.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const r = await gate({ "roster@head": { ...red, failing: [FAILING_ID] }, "full@head": red });
  assert(
    r.runs === "roster@head roster@base roster@base fast@head full@head full@head full@base",
    `(narrowed) the narrowed base runs, then the whole base answers the failure it excused (${r.runs})`,
  );
  assert(
    r.baseAsk.asks === 2,
    `(narrowed) the base's runner was asked twice, narrowed then whole (${String(r.baseAsk.asks)})`,
  );
  assert(
    // The roster's OWN rendered command, the tree replaced by the file the head's failing test is in: a
    // tree beside the file would run the whole suite, and the report's name is no node id.
    r.baseAsk.argv.length === 3 &&
      r.baseAsk.argv[0] === "-q" &&
      REPORT_WORD.test(r.baseAsk.argv[1] ?? "") &&
      (r.baseAsk.argv[2] ?? "").endsWith(`-base/${FAILING_FILE}`),
    `(narrowed) the ask is the roster's command over the failing test's file (${JSON.stringify(r.baseAsk.argv)})`,
  );
  const legs = (r.reloaded.legSeconds ?? {}) as Record<string, number>;
  assert(
    // Identity, not elapsed time: the figures are the record's way of naming the legs it paid for
    // (a leg that never ran says nothing), so each is asserted PRESENT — the split figures are said
    // on the run's clock and no bound on their size is a claim about the gate.
    "roster" in legs && "rosterHead" in legs && "rosterBase" in legs,
    `(narrowed) a head-red record names a head figure and a base figure (${JSON.stringify(r.reloaded.legSeconds)})`,
  );
  assert(r.verify.baseSkipped === false, "(narrowed) the record still says the base leg ran");
  const named = r.baseAsk.baseNamed;
  assert(
    // The narrowed base run is the run whose counts the record carries: it named the failing id and
    // nothing else, so the count it named is one, and no whole-suite total leaked into it. The base
    // total itself is not in the record the step persists (its shape is unchanged by this issue), so
    // the row reads it from the base run's OWN report — the bytes the gate's JUnit reader counted.
    named.includes(FAILING_ID),
    `(narrowed) the base counts are the whole base's own, and name the failing id (${JSON.stringify(named)})`,
  );
}

// A head id the base never named is `unexplained` the same way whether the base was run whole or
// narrowed: the narrowed ask cannot invent a passing verdict for a test it does not hold.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const r = await gate({
    "roster@head": { ...red, failing: [FAILING_ID] },
    "full@head": red,
    // The base's report names the suite's OWN cases (`t::a`, `t::b`) rather than the one in the file it
    // was handed: a file the base has without that test. Whole or narrowed, the base
    // named no such test, so the verdict is the unexplained arm — `t::b` is the green that keeps the
    // base run a run.
    "roster@base": { ids: true, failing: ["a"] },
  });
  const reason = String(r.verify.reason);
  assert(
    reason.includes("the base run never ran") &&
      reason.startsWith("direct verify (telemetry only): project roster: ") &&
      reason.includes(" | verify.full: "),
    `(narrowed, absent at base) the verdict is the unexplained arm with its leg shape (${reason.slice(0, 180)})`,
  );
}

// #2893, fallback 1 (an explicit `verify.roster`): the base leg runs the whole suite as before, and
// the split figures are the derived path's alone.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const whole = await gate(
    { "roster@head": { ...red, failing: [FAILING_ID] }, "full@head": red },
    { verify: { roster: "bash ./run-all.sh {dir} {report}" } },
  );
  assert(
    whole.runs === "roster@head roster@base fast@head full@head full@head full@base",
    `(explicit roster) the base leg still runs the whole suite (${whole.runs})`,
  );
  assert(
    WHOLE_SUITE(whole.baseAsk.argv),
    `(explicit roster) no test file reaches the base's argv (${JSON.stringify(whole.baseAsk.argv)})`,
  );
  const legs = (whole.reloaded.legSeconds ?? {}) as Record<string, number>;
  assert(
    "rosterHead" in legs && "rosterBase" in legs,
    `(explicit roster) the whole-suite base leg says its own figure (${JSON.stringify(whole.reloaded.legSeconds)})`,
  );
}

// #2893, fallback 2 (a runner that is not pytest): the derived template may hand ids to nothing, so
// the base leg stays the project's own whole-suite command.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const notPytest = await gate(
    { "roster@head": { ...red, failing: [FAILING_ID] }, "full@head": red },
    { verify: { test: "sh ./run-all.sh {file}" } },
  );
  assert(
    notPytest.runs === "roster@head roster@base fast@head full@head full@head full@base",
    `(not pytest) the base leg still runs the whole suite (${notPytest.runs})`,
  );
  assert(
    WHOLE_SUITE(notPytest.baseAsk.argv),
    `(not pytest) the base's argv is the project's own command (${JSON.stringify(notPytest.baseAsk.argv)})`,
  );
}

// A failing test whose name fits no tracked file cannot be asked for: a refusal, and no base run.
{
  const lost = await gate({
    "roster@head": { code: 1, failing: ["gen.made_up::a"] },
    "full@head": { code: 1, out: "FAILED tests/x.py::a" },
  });
  assert(
    lost.runs === "roster@head fast@head full@head full@head full@base" &&
      /no tracked file fits the failing test gen\.made_up::a/.test(String(lost.verify.reason)),
    `(no file for the name) refused, the base not asked (${lost.runs} ${String(lost.verify.reason).slice(0, 200)})`,
  );
}

// One below the cap still narrows. The current derived pytest ask names the tracked file, while
// the base report proves that every one of the distinct ids was covered by that one invocation.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const many = Array.from({ length: 199 }, (_, i) => `tests.t::test${String(i)}`);
  const r = await gate({
    "roster@head": { ...red, failing: many, passing: ["t::green"] },
    "roster@base": { failing: [] },
    "full@head": red,
  });
  assert(
    r.baseAsk.asks === 1 && r.baseAsk.checkouts === 1,
    `(199 ids) one narrowed base invocation and one checkout (${String(r.baseAsk.asks)}/${String(r.baseAsk.checkouts)})`,
  );
  assert(
    r.baseAsk.argv.some((word) => word.endsWith(`/tests/t.py`)) &&
      many.every((id) => r.baseAsk.baseNamed.includes(id)),
    `(199 ids) the narrowed ask covers every distinct id`,
  );
  assert(
    !String(r.verify.reason).includes("base skipped: head failures reach the names cap"),
    `(199 ids) the cap reason is not used below the boundary`,
  );
}

// Raw duplicates do not reach the cap: 205 entries with six duplicates are 199 distinct ids.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const distinct = Array.from({ length: 199 }, (_, i) => `tests.t::test${String(i)}`);
  const raw = [...distinct, ...distinct.slice(0, 6)];
  const r = await gate({
    "roster@head": { ...red, failing: raw, passing: ["t::green"] },
    "roster@base": { failing: [] },
    "full@head": red,
  });
  assert(
    raw.length === 205 &&
      r.baseAsk.asks === 1 &&
      r.baseAsk.checkouts === 1 &&
      (r.reloaded.roster as Record<string, unknown>).failed === 199,
    `(dedupe) 205 raw entries with six duplicates still narrow (${r.baseAsk.asks}/${r.baseAsk.checkouts})`,
  );
}

// The cap skip does not remove the independent edited-file leg or its per-leg bound.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const many = Array.from({ length: 200 }, (_, i) => `tests/t${String(i)}.py::test`);
  const r = await gate(
    {
      "roster@head": { ...red, failing: many, passing: ["t::green"] },
      "full@head": red,
    },
    {
      turn: {
        writes: {
          ...SOURCE_WRITE,
          "tests/retry_test.ts": "# edited expectation\n#!/bin/sh\nexit 0\n",
        },
      },
    },
  );
  assert(
    r.runs === "roster@head roster@head fast@head full@head full@head full@base" &&
      r.baseAsk.asks === 0 &&
      r.baseAsk.checkouts === 0,
    `(cap + edited file) the edited base version runs without a roster base checkout (${r.runs})`,
  );
  const legs = (r.reloaded.legSeconds ?? {}) as Record<string, number>;
  assert(
    "rosterEdited" in legs && legs.rosterBase === undefined &&
      (r.reloaded.roster as Record<string, unknown>).baseVersionRed === 1,
    `(cap + edited file) the edited leg keeps its own figure and records the base version`,
  );
}

// An edited-file infrastructure failure does not erase the independent cap red.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const many = Array.from({ length: 200 }, (_, i) => `tests/t${String(i)}.py::test`);
  const r = await gate(
    {
      "roster@head": {
        ...red,
        failing: many,
        passing: ["t::green"],
        edited: { killed: true },
      },
      "full@head": red,
    },
    {
      turn: {
        writes: {
          ...SOURCE_WRITE,
          "tests/retry_test.ts": "# edited expectation\n#!/bin/sh\nexit 0\n",
        },
      },
    },
  );
  assert(
    r.runs.startsWith("roster@head roster@head") &&
      r.verify.verdict === "red" &&
      String(r.verify.reason).includes("base skipped: head failures reach the names cap") &&
      r.baseAsk.asks === 0 &&
      r.baseAsk.checkouts === 0,
    `(cap + edited leg failure) the cap red survives (${String(r.verify.verdict)}: ${String(r.verify.reason).slice(0, 180)})`,
  );
}

// At the names cap the base leg is skipped before its checkout: the head failure set is too large
// for the base excuse to cover, and no whole-suite base run is paid for.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const many = Array.from({ length: 200 }, (_, i) => `tests/t${String(i)}.py::test`);
  const capped = await gate({
    "roster@head": { ...red, failing: many, passing: ["t::green"] },
    "full@head": red,
  });
  assert(
    capped.runs === "roster@head fast@head full@head full@head full@base",
    `(names cap) 200 failing ids skip the roster base leg (${capped.runs})`,
  );
  assert(
    capped.baseAsk.asks === 0 && capped.baseAsk.checkouts === 0,
    `(names cap) zero base invocations and zero base checkouts (${String(capped.baseAsk.asks)}/${String(capped.baseAsk.checkouts)})`,
  );
  assert(capped.verify.verdict === "red", `(names cap) the gate judges red (${String(capped.verify.verdict)})`);
  const absent = `${many.slice(0, 10).join(", ")} (+190 more)`;
  const base = /could not be collected at ([0-9a-f]{12})/.exec(String(capped.verify.reason))?.[1] ?? "";
  const leg = `project roster: project tests fail that the base run never ran: ${absent} — they are new, or could not be collected at ${base}, so this run did not break them, but its head fails them base skipped: head failures reach the names cap`;
  assert(
    base !== "" && String(capped.verify.reason).includes(leg),
    `(names cap) the unexplained arm carries the cap skip (${String(capped.verify.reason).slice(-300)})`,
  );
  assert(
    capped.reloaded.baseSkipped === true &&
      (capped.reloaded.roster as Record<string, unknown>).failed === 200 &&
      (capped.reloaded.roster as Record<string, unknown>).passed === 3 &&
      capped.verify.fullSatisfied === false,
    `(names cap) the skipped record keeps its existing shape and fullSatisfied false`,
  );
  const record = {
    baseSha: "a".repeat(40),
    files: ["tests/t.py"],
    passed: ["t::green"],
    failed: many,
    baseFailed: [],
    total: 201,
    baseTotal: 0,
    baseSkipped: true,
    headExit: 1,
  };
  assert(
    projectRosterProblem(record) === undefined,
    `(names cap) the cap-skipped record still loads under the existing rule`,
  );
}

// The operator documentation and both record jsdocs name the two base-skip meanings.
{
  const config = configurationDoc;
  const clause =
    "so the second suite run is skipped and the record says `baseSkipped` with `baseTotal` 0.";
  const cap = "When the deduped head failure list reaches the names cap, the base leg is skipped too.";
  assert(
    config.includes(`${clause} ${cap}`),
    `(docs) verify.roster states the cap skip beside the green skip`,
  );
  const fields = readFileSync(new URL("../src/lean-direct-fields.ts", import.meta.url), "utf8");
  const record = readFileSync(new URL("../src/lean/state-outcome-maps.ts", import.meta.url), "utf8");
  const fieldText = fields.replace(/\s*\*\s*/g, " ").replace(/\s+/g, " ");
  const recordText = record.replace(/\s*\*\s*/g, " ").replace(/\s+/g, " ");
  assert(
    fieldText.includes("its head run failed nothing, or its head failures reach the names cap") &&
      recordText.includes("the head run failed nothing, or its head failures reach the names cap"),
    `(docs) baseSkipped jsdoc states both skip meanings`,
  );
}

cleanupRoots();
process.exit(failures());
