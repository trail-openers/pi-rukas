#!/usr/bin/env bun
/**
 * lean #2893 — the roster's base leg asks the head's failing ids instead of the whole suite.
 *
 * Both red arms of the roster base leg range over the head run's own failing tests, so the base
 * checkout's runner can be asked for exactly those ids in ONE invocation rather than paying the whole
 * project suite a second time. Each row below reads what that ask actually carried: its argv, how many
 * times the runner was called in the base tree, the base counts the record holds, and which leg figures
 * name the base run. The rows are the fallbacks too — an explicit `verify.roster`, a runner that is not
 * pytest, an id the template cannot express, a failure set at the names cap — each of which keeps the
 * whole-suite base leg rather than recording a partial ask.
 *
 * Same harness as the run-counting suite it sits beside: the real `direct` step and the real gate over a
 * real repository, with only the project's own command stubbed, and that stub counting the runs.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  FAILING_ID,
  REPORT_WORD,
  WHOLE_SUITE,
  gate,
} from "./lib/lean-direct-gate-harness.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

// #2893: a head-red gate asks the base's runner for the head's FAILING ids, in one invocation, and
// pays one fewer suite execution than the whole-suite base leg did. The ids are the head report's
// own failing names, the record still says the base ran as many tests as it named, and the leg
// figures say which base leg was paid for.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const r = await gate({ "roster@head": { ...red, failing: [FAILING_ID] }, "full@head": red });
  assert(
    r.runs === "roster@head roster@base fast@head full@head full@head full@base",
    `(narrowed) one base runner invocation, not two whole suites (${r.runs})`,
  );
  assert(
    r.baseAsk.asks === 1,
    `(narrowed) the base's runner was asked exactly once (${String(r.baseAsk.asks)})`,
  );
  assert(
    // The ask is the roster's OWN rendered command with the head's node id appended AFTER the tree:
    // the report flag still leads, the tree still sits before the ids, and the id is the last word —
    // one invocation carrying every id, and no id where a flag could swallow it.
    r.baseAsk.argv[0] === "-q" &&
      REPORT_WORD.test(r.baseAsk.argv[1] ?? "") &&
      (r.baseAsk.argv[2] ?? "").endsWith("-base") &&
      r.baseAsk.argv[r.baseAsk.argv.length - 1] === FAILING_ID &&
      !(r.baseAsk.argv[1] ?? "").includes("::"),
    `(narrowed) the ask is the roster's command with the failing node id appended (${JSON.stringify(r.baseAsk.argv)})`,
  );
  assert(
    r.baseAsk.argv.some((w) => REPORT_WORD.test(w)) &&
      r.baseAsk.argv.some((w) => w.endsWith("-base")),
    `(narrowed) the ask keeps the roster's own report pair and tree (${JSON.stringify(r.baseAsk.argv)})`,
  );
  const legs = (r.reloaded.legSeconds ?? {}) as Record<string, number>;
  assert(
    // Identity, not elapsed time: the figures are the record's way of naming the legs it paid for
    // (a leg that never ran says nothing), so each is asserted PRESENT — the split figures are said
    // on the run's clock and no bound on their size is a claim about the gate.
    "roster" in legs && "rosterHead" in legs && "rosterBase" in legs,
    `(narrowed) a head-red record names a head figure and a base figure (${JSON.stringify(r.reloaded.legSeconds)})`,
  );
  assert(
    r.verify.baseSkipped === false,
    "(narrowed) the record still says the base leg ran",
  );
  const named = r.baseAsk.baseNamed;
  assert(
    // The narrowed base run is the run whose counts the record carries: it named the failing id and
    // nothing else, so the count it named is one, and no whole-suite total leaked into it. The base
    // total itself is not in the record the step persists (its shape is unchanged by this issue), so
    // the row reads it from the base run's OWN report — the bytes the gate's JUnit reader counted.
    named.length === 1 && named[0] === FAILING_ID,
    `(narrowed) the base counts are the narrowed run's own (${JSON.stringify(named)})`,
  );
}

// A head id the base never named is `unexplained` the same way whether the base was run whole or
// narrowed: the narrowed ask cannot invent a passing verdict for a test it does not hold.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const r = await gate({
    "roster@head": { ...red, failing: [FAILING_ID] },
    "full@head": red,
    // The base's report names the suite's OWN cases (`t::a`, `t::b`) rather than the node id it was
    // handed: what pytest at the base does with an id it never collected. Whole or narrowed, the base
    // named no such test, so the verdict is the unexplained arm — `t::b` is the green that keeps the
    // base run a run.
    "roster@base": { ids: true, failing: ["a"] },
  });
  assert(
    String(r.verify.reason).includes("the base run never ran"),
    `(narrowed, absent at base) the verdict is the unexplained arm (${String(r.verify.reason).slice(0, 180)})`,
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
    `(explicit roster) no node id reaches the base's argv (${JSON.stringify(whole.baseAsk.argv)})`,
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

// #2893, fallback 3 (an id the template cannot express as an ask): the head run's ONE failing test is
// named with a name no ask can carry, so the base leg must be the WHOLE suite rather than a partial
// ask over the ids that could be expressed. The argv is what the row judges: it carries the roster's
// own report pair and tree, and no node id — a narrowed run would end in one.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const doubtful = await gate({
    "roster@head": { code: 1, failing: ["a name with spaces"] },
    "full@head": red,
  });
  assert(
    doubtful.runs === "roster@head roster@base fast@head full@head full@head full@base",
    `(inexpressible id) the base leg runs the whole suite instead of a partial ask (${doubtful.runs})`,
  );
  assert(
    WHOLE_SUITE(doubtful.baseAsk.argv),
    `(inexpressible id) no partial ask is recorded (${JSON.stringify(doubtful.baseAsk.argv)})`,
  );
  assert(
    doubtful.baseAsk.asks === 1 &&
      doubtful.baseAsk.argv.some((w) => REPORT_WORD.test(w)) &&
      doubtful.baseAsk.argv.some((w) => w.endsWith("-base")),
    `(inexpressible id) the base's ask is the roster's own whole-suite command, once (${JSON.stringify(doubtful.baseAsk.argv)})`,
  );
}

// #2893, fallback 4 (the head failures reach the names cap): the whole suite answers a failure set
// the record cannot name in full, so no partial ask is ever taken down to the cap.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const many = Array.from({ length: 200 }, (_, i) => `tests/t${String(i)}.py::test`);
  const capped = await gate({
    "roster@head": { ...red, failing: many },
    "full@head": red,
  });
  assert(
    capped.runs === "roster@head roster@base fast@head full@head full@head full@base",
    `(names cap) 200 failing ids fall back to the whole suite (${capped.runs})`,
  );
  assert(
    WHOLE_SUITE(capped.baseAsk.argv),
    `(names cap) no capped ask is ever recorded (${JSON.stringify(capped.baseAsk.argv.slice(0, 4))})`,
  );
}

cleanupRoots();
process.exit(failures());
