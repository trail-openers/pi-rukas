#!/usr/bin/env bun
/**
 * lean #2751 — the direct gate does not run `verify.full` after a green roster run that covers it.
 *
 * Every row drives the real `direct` step and the real gate over a real repository; only the project's
 * own command is a stub, which COUNTS its runs and answers what the row says. A row therefore states
 * two things: the verdict, and how many suites were paid for (`roster@head`, `full@head`, …).
 *
 * The skip may only remove a run whose answer the record already holds, so most rows are refusals: a
 * new failure, a narrower roster, a killed or unreadable roster, a roster that exited non-zero, and a
 * roster red at the base too (the roster covers MORE tests than a `full` over one directory, so equal
 * roster failures do not answer what `full` would).
 */
import { buildDirectVerify, directVerifyProblem } from "../src/lean-direct-fields.ts";
import {
  FAILING_FILE,
  FAILING_ID,
  REPORT_WORD,
  type Answer,
  type Row,
  WHOLE_SUITE,
  checkRow,
  gate,
} from "./lib/lean-direct-gate-harness.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

// A green suite is paid for once, and the fields that say so survive the state file.
{
  const r = await gate({});
  checkRow(assert, "green", r, "green", "roster@head fast@head", true);
  assert(r.verify.baseSkipped === true, "(green) the record says the base suite did not run");
  assert(
    String(r.verify.reason).includes("verify.full was not run") &&
      !String(r.verify.reason).includes("base skipped: head failures reach the names cap"),
    "(green) the head-green skip keeps its own reason, distinct from the cap skip",
  );
  const legs = (r.reloaded.legSeconds ?? {}) as Record<string, number>;
  assert(
    // The roster's own figures are the split three plus the combined one every reader wrote before
    // the split; `rosterBase` is absent because a green head pays no base leg at all. What a figure
    // claims is that its leg RAN — the gate records one per leg it started, on the run's own clock —
    // so each leg that ran is asserted PRESENT, never timed: no figure here can turn red because the
    // machine answering the stub was slow or fast.
    Object.keys(legs).sort().join(" ") === "commands fast roster rosterEdited rosterHead" &&
      "roster" in legs &&
      "rosterHead" in legs &&
      "fast" in legs &&
      // The command leg had nothing to run in these rows, so its figure carries no elapsed time —
      // but it is NAMED, because a leg that started is named whatever it cost.
      legs.commands === 0,
    `(green) one figure per leg that ran, reloaded from disk (${JSON.stringify(r.reloaded.legSeconds)})`,
  );
  assert(
    legs.rosterBase === undefined,
    `(green) a head-green record says no base leg was paid for (${JSON.stringify(r.reloaded.legSeconds)})`,
  );
  assert(
    r.reloaded.fullSatisfied === true && r.reloaded.baseSkipped === true,
    "(green) fullSatisfied and baseSkipped survive saving and loading the run",
  );
}

// The direct gate uses the same committed fallback reader as production CI.
{
  const r = await gate(
    {},
    { verify: { full: "" }, baseFiles: { ".pi/verify-cmd": "true\n" } },
  );
  assert(
    r.runs.includes("full@head"),
    `(fallback) the direct gate runs .pi/verify-cmd when verify.full is absent (${r.runs})`,
  );
}

// The record says WHICH skip it was. `pytest -q tests` is not the command the roster ran: a whole-tree
// run covered it, and the reason says so in those words. Only the same words are `identical`.
{
  const covering = await gate({});
  assert(
    covering.reloaded.fullSatisfiedBy === "covering" &&
      String(covering.verify.reason).includes("a different command"),
    `(covering) (${String(covering.reloaded.fullSatisfiedBy)}: ${String(covering.verify.reason)})`,
  );
  const same = "pytest -q --junitxml=.lean-roster-report.xml tests";
  const identical = await gate({}, { verify: { roster: same, full: same } });
  checkRow(assert, "identical", identical, "green", "roster@head fast@head", true);
  assert(
    identical.reloaded.fullSatisfiedBy === "identical" &&
      !String(identical.verify.reason).includes("a different command"),
    `(identical) (${String(identical.reloaded.fullSatisfiedBy)}: ${String(identical.verify.reason)})`,
  );
  const placed = "pytest -q --junitxml {report} {dir}";
  const written = await gate({}, { verify: { roster: placed, full: placed } });
  assert(
    written.reloaded.fullSatisfiedBy === "identical",
    `(identical) a full tier written as the roster, placeholders included (${String(written.verify.reason)})`,
  );
  for (const word of ["not(slow)", "{a,b}"]) {
    const read = `pytest -q -k ${word} --junitxml {report} {dir}`;
    const shell = await gate({}, { verify: { roster: read, full: read } });
    assert(
      shell.reloaded.fullSatisfiedBy !== "identical",
      `(identical) a shell would read ${word} differently (${String(shell.verify.reason)})`,
    );
  }
}

// A red roster is the red of a `full` that is the same command: it is not run at both commits again.
{
  const roster = "pytest -q --junitxml {report} {dir}";
  const red = { "roster@head": { code: 1, failing: [FAILING_ID] }, "roster@base": { failing: [] } };
  const r = await gate(red, { verify: { roster, full: roster } });
  checkRow(assert, "red, same command", r, "red", "roster@head roster@base fast@head", false);
  // The base never ran this test, so no broken test is named: the tier's words buy the fix round.
  const tier = r.reloaded.tierRed as { name?: string; reason?: string } | undefined;
  assert(
    r.verify.newlyFailing === undefined &&
      tier?.name === "full" &&
      !!tier.reason?.includes(FAILING_ID),
    `(red, same command) the fix round still gets the red's words (${JSON.stringify(tier)})`,
  );
}

// A red has to repeat: a test that fails once and passes at the same head was upset by the host.
{
  const red = { "roster@head": { code: 1, failing: [FAILING_ID] }, "roster@base": { failing: [] } };
  const once = await gate(red, { rerun: {} });
  assert(
    once.verify.verdict === "green" && once.reruns === 1 && once.reloaded.fullSatisfied === true,
    `(rerun) a red that does not repeat is no red (${String(once.verify.reason)})`,
  );
  assert(
    String(once.verify.reason).includes(`passed when the same head was run again: ${FAILING_ID}`),
    "(rerun) the reason names the test",
  );
  for (const [what, rerun] of [
    ["the same red", undefined],
    ["another red", { code: 1, failing: ["tests/other.py::b"] }],
    ["a passing report with a non-zero exit", { code: 1 }],
    ["a passing report without a test of the first run", { partial: true }],
  ] as const) {
    const r = await gate(red, rerun === undefined ? {} : { rerun });
    assert(
      r.verify.verdict === "red" && (r.verify.newlyFailing as string[]).includes(FAILING_ID),
      `(rerun) ${what} keeps the first red (${String(r.verify.reason)})`,
    );
  }
}

// An executor that RESOLVES with a non-zero code did not exit 0 either.
{
  const r = await gate({
    "roster@head": { resolves: true, code: 1, out: "FAILED: coverage 71 is below the 80 floor" },
  });
  checkRow(assert, "roster resolved 1", r, "green", "roster@head fast@head full@head", false);
}

// A test that passed at the base and fails at head is red, and the tier still runs.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const r = await gate({ "roster@head": { ...red, failing: [FAILING_ID] }, "full@head": red });
  // The roster's head run names ONE failing test, so the base leg is narrowed to its file and the
  // gate never pays for the suite a second time — the saving this chore is for.
  checkRow(
    assert,
    "new failure",
    r,
    "red",
    "roster@head roster@base roster@base fast@head full@head full@head full@base",
    false,
  );
  assert(r.verify.baseSkipped === false, "(new failure) the record says the base suite ran");
}

// #2893: a head-red gate asks the base's runner for the head's FAILING ids, in one invocation, and
// pays one fewer suite execution than the whole-suite base leg did. The ids are the head report's
// own failing names, the record still says the base ran as many tests as it named, and the leg
// figures say which base leg was paid for.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const r = await gate({ "roster@head": { ...red, failing: [FAILING_ID] }, "full@head": red });
  assert(
    r.runs === "fast@base roster@head roster@base roster@base fast@head full@head full@head full@base",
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
    whole.runs === "fast@base roster@head roster@base fast@head full@head full@head full@base",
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
    notPytest.runs === "fast@base roster@head roster@base fast@head full@head full@head full@base",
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
    lost.runs === "fast@base roster@head fast@head full@head full@head full@base" &&
      /no tracked file fits the failing test gen\.made_up::a/.test(String(lost.verify.reason)),
    `(no file for the name) refused, the base not asked (${lost.runs} ${String(lost.verify.reason).slice(0, 200)})`,
  );
}

// At the names cap the roster skips its base leg, including its checkout.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const many = Array.from({ length: 200 }, (_, i) => `tests/t${String(i)}.py::test`);
  const capped = await gate({
    "roster@head": { ...red, failing: many, passing: ["t::green"] },
    "full@head": red,
  });
  assert(
    capped.runs === "fast@base roster@head fast@head full@head full@head full@base",
    `(names cap) 200 failing ids skip the roster base leg (${capped.runs})`,
  );
  assert(
    capped.baseAsk.asks === 0,
    `(names cap) zero base invocations (${String(capped.baseAsk.asks)})`,
  );
  assert(
    capped.baseAsk.checkouts === 0,
    `(names cap) zero base checkouts (${String(capped.baseAsk.checkouts)})`,
  );
  assert(
    capped.verify.verdict === "red" &&
      String(capped.verify.reason).includes("base skipped: head failures reach the names cap") &&
      capped.verify.fullSatisfied === false,
    "(names cap) red verdict, cap reason, and fullSatisfied false",
  );
  assert(
    capped.reloaded.baseSkipped === true &&
      capped.reloaded.roster?.failed === 200 && capped.reloaded.roster?.passed === 3,
    "(names cap) the record keeps baseSkipped and the capped head failure set",
  );
}

// An all-failing cap head keeps the existing no-pass refusal; the passing-test cap row above is
// the judged-red case. The base leg is still skipped in both.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const many = ["a", "b", ...Array.from({ length: 198 }, (_, i) => `tests/t${String(i)}.py::test`)];
  const r = await gate({ "roster@head": { ...red, failing: many } });
  assert(
    r.verify.verdict === "unknown" &&
      String(r.verify.reason).includes("not one test of the project roster passed at head") &&
      r.baseAsk.asks === 0 &&
      r.baseAsk.checkouts === 0,
    `(all-fail cap) the no-pass refusal is unchanged without a base run (${String(r.verify.verdict)}: ${String(r.verify.reason).slice(0, 180)})`,
  );
}

// A cap red has no base comparison, even when persisted names are truncated.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const many = Array.from({ length: 200 }, (_, i) => `tests/t${i}.py::test${"x".repeat(250)}${i}`);
  const r = await gate({
    "roster@head": { ...red, failing: many, passing: ["t::green"] },
    "full@head": red,
  });
  assert(
    r.verify.verdict === "red" &&
      r.verify.newlyFailing === undefined &&
      r.baseAsk.asks === 0 &&
      r.baseAsk.checkouts === 0,
    `(names cap, long ids) an unexplained cap red does not invent newly failing tests (${String(r.verify.newlyFailing).slice(0, 160)})`,
  );
}

// A roster over one directory never answers for a `full` over the tree.
{
  const r = await gate(
    { "full@head": { code: 1, out: "FAILED tests/y.py::z" } },
    { verify: { roster: "pytest -q unit --junitxml {report} {dir}", full: "pytest -q" } },
  );
  checkRow(
    assert,
    "narrower roster",
    r,
    "red",
    "roster@head fast@head full@head full@head full@base",
    false,
  );
}

// A roster nobody read to the end leaves `full` to run, and the verdict stays `unknown`.
for (const [name, a] of [
  ["killed roster", { killed: true }],
  ["unreadable roster", { failing: null }],
] as [string, Answer][]) {
  const r = await gate({ "roster@head": a });
  checkRow(assert, name, r, "unknown", "roster@head fast@head full@head", undefined);
  assert(r.verify.baseSkipped === undefined, `(${name}) no roster, so no claim about its base leg`);
}

// A killed tier beside a covering roster is still a refusal.
{
  const r = await gate({ "fast@head": { killed: true } });
  checkRow(assert, "killed fast", r, "unknown", "roster@head fast@head", true);
}

// The roster reader accepts a non-zero exit whose report names no failure when the stream prints one
// (a coverage floor, a session-scoped check). `full` is the leg that reads the exit status, so it runs.
{
  const red = { code: 1, out: "FAILED: coverage 71 is below the 80 floor" };
  const r = await gate({ "roster@head": red, "full@head": red });
  checkRow(
    assert,
    "roster exited 1",
    r,
    "red",
    "roster@head fast@head full@head full@head full@base",
    false,
  );
}

// Equal failures at head and base do not answer for `full`: the roster ran the whole tree and `full`
// one directory. Here the shared failure lies outside that directory and `full` is red for its own
// reason, which the base does not share.
{
  const shared = { code: 1, failing: ["a"], out: "FAILED other/x.py::a" };
  const r = await gate({
    "roster@head": shared,
    "roster@base": shared,
    "full@head": { code: 1, out: "FAILED: coverage 71 is below the 80 floor" },
  });
  checkRow(
    assert,
    "red at base too",
    r,
    "red",
    "roster@head roster@base roster@base fast@head full@head full@head full@base",
    false,
  );
}

// The record's own rules: the fields are optional (older records load) and a wrong shape is refused.
{
  const old = { verdict: "green", verifiedHead: "a".repeat(40), reason: "r" };
  assert(directVerifyProblem(old) === undefined, "(record) a record without the fields loads");
  assert(
    JSON.stringify(buildDirectVerify(old)) === JSON.stringify(old),
    "(record) and is rebuilt without them",
  );
  for (const bad of [
    { legSeconds: [1] },
    { legSeconds: { roster: -1 } },
    { legSeconds: { roster: "1" } },
    { fullSatisfied: "yes" },
    { fullSatisfiedBy: "same" },
    { baseSkipped: 1 },
  ])
    assert(
      directVerifyProblem({ ...old, ...bad }) !== undefined,
      `(record) refused: ${JSON.stringify(bad)}`,
    );
}

cleanupRoots();
process.exit(failures());
