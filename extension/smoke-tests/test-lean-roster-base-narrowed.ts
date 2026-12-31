#!/usr/bin/env bun
/**
 * lean #2893 — the roster's base leg asks for the head's failing files instead of the whole suite.
 *
 * Both red arms of the roster base leg range over the head run's own failing tests, so the base
 * checkout's runner can be asked for exactly their files in ONE invocation rather than paying the whole
 * project suite a second time. Each row below reads what that ask actually carried: its argv, how many
 * times the runner was called in the base tree, the base counts the record holds, and which leg figures
 * name the base run. The rows are the fallbacks too — an explicit `verify.roster` or a runner that is not pytest keeps
 * the whole-suite base leg below the cap; a failure set at the names cap skips the base leg instead.
 *
 * Same harness as the run-counting suite it sits beside: the real `direct` step and the real gate over a
 * real repository, with only the project's own command stubbed, and that stub counting the runs.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { directVerifyProblem } from "../src/lean-direct-fields.ts";
import { projectRosterProblem } from "../src/lean/state-outcome-maps.ts";
import { buildProjectRoster } from "../src/lean/verify-roster.ts";
import {
  FAILING_FILE,
  FAILING_ID,
  REPORT_WORD,
  WHOLE_SUITE,
  assertCapSkip,
  gate,
} from "./lib/lean-direct-gate-harness.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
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

// The names cap is judged on the deduped, nonblank head failures, not on the raw report count.
const manyIds = (n: number) => Array.from({ length: n }, (_, i) => `tests.t${String(i)}::test`);
const CAP_SKIP = "base skipped: head failures reach the names cap";
const ONE_BASE = "roster@head roster@base fast@head full@head full@head full@base";
const NO_BASE = "roster@head fast@head full@head full@head full@base";

// One below the cap the base leg still runs once. The current derived pytest ask names the tracked
// file, while the base report proves that every distinct id was covered by that one invocation.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const ids = Array.from({ length: 199 }, (_, i) => `tests.t::test${String(i)}`);
  const r = await gate({
    "roster@head": { ...red, failing: ids, passing: ["t::green"] },
    "roster@base": { failing: [] },
    "full@head": red,
  });
  assert(
    r.runs === ONE_BASE && r.baseAsk.asks === 1 && r.baseAsk.checkouts === 1,
    `(199 ids) one narrowed base invocation and one checkout (${r.runs}; ${String(r.baseAsk.asks)}/${String(r.baseCheckouts)})`,
  );
  assert(
    r.baseAsk.argv.some((word) => word.endsWith("/tests/t.py")) &&
      ids.every((id) => r.baseAsk.baseNamed.includes(id)),
    "(199 ids) the narrowed ask covers every distinct id",
  );
  assert(!String(r.verify.reason).includes(CAP_SKIP), "(199 ids) the cap skip reason is absent");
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
      r.runs === ONE_BASE &&
      r.baseAsk.asks === 1 &&
      r.baseCheckouts === 1 &&
      (r.reloaded.roster as Record<string, unknown>).failed === 199 &&
      r.baseAsk.baseNamed.length === 205 &&
      new Set(r.baseAsk.baseNamed).size === 199 &&
      distinct.every((id) => r.baseAsk.baseNamed.includes(id)),
    `(dedupe) 205 raw entries with six duplicates still narrow (${r.baseAsk.asks}/${String(r.baseCheckouts)})`,
  );
}

// At the cap there is no base checkout or runner invocation. A passing head test keeps this a
// judged red rather than the no-pass refusal, and the record keeps the existing skipped shape.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const ids = manyIds(200);
  const capped = await gate({
    "roster@head": { ...red, failing: ids, passing: ["t::green"] },
    "full@head": red,
  });
  assert(
    capped.verify.verdict === "red",
    `(names cap) verdict red (got ${String(capped.verify.verdict)})`,
  );
  assert(capped.runs === NO_BASE, `(names cap) runs: ${NO_BASE} (got ${capped.runs})`);
  assert(capped.verify.fullSatisfied === false, "(names cap) fullSatisfied false");
  assert(
    capped.outcome.kind === "delivered",
    "(names cap) the outcome is a judgement, not a refusal",
  );
  assertCapSkip(assert, capped);
  const reason = String(capped.verify.reason);
  const base = /could not be collected at ([0-9a-f]{12})/.exec(reason)?.[1] ?? "";
  const absent = `${ids.slice(0, 10).join(", ")} (+190 more)`;
  const leg = `project roster: project tests fail that the base run never ran: ${absent} — they are new, or could not be collected at ${base}, so this run did not break them, but its head fails them ${CAP_SKIP}`;
  assert(
    base !== "" &&
      reason.startsWith("direct verify (telemetry only): project roster: ") &&
      reason.includes(leg) &&
      reason.includes(" | verify.full: "),
    `(names cap) the exact unexplained-arm reason and leg shape (${reason.slice(-300)})`,
  );
  const compact = capped.reloaded.roster as
    | { total?: number; failed?: number; passed?: number }
    | undefined;
  assert(
    capped.verify.baseSkipped === true &&
      capped.reloaded.baseSkipped === true &&
      compact?.total === 203 &&
      compact.failed === 200 &&
      compact.passed === 3,
    "(names cap) the loaded direct record says the base was skipped",
  );
  assert(
    directVerifyProblem(capped.reloaded) === undefined,
    "(names cap) the loaded direct record passes its load rule",
  );
}

// Drive the roster itself as well as the direct-step compact record: the full skipped record must
// survive the unchanged ProjectRosterRecord load rule, and no base worktree may be requested.
{
  const repoRoot = mkdtempSync(path.join(tmpdir(), "roster-cap-repo-"));
  const wt = mkdtempSync(path.join(tmpdir(), "roster-cap-head-"));
  const baseSha = "a".repeat(40);
  const ids = manyIds(200);
  const xml = `<testsuite><testcase classname="t" name="a"/>${ids
    .map((id) => {
      const [classname, name] = id.split("::");
      return `<testcase classname="${classname}" name="${name}"><failure/></testcase>`;
    })
    .join("")}</testsuite>`;
  let checkouts = 0;
  let baseRuns = 0;
  const exec = (async (cmd: string, o: Record<string, unknown> = {}) => {
    if (cmd === "git") {
      const argv = o.argv as string[];
      if (argv.includes("ls-tree"))
        return { stdout: `tests/retry_test.ts${String.fromCharCode(0)}` };
      if (argv.includes("diff")) return { stdout: "" };
      if (argv.some((word, i) => word === "worktree" && argv[i + 1] === "add")) checkouts++;
    }
    if (cmd === "pytest") {
      if (String(o.cwd).endsWith("-base")) baseRuns++;
      const report = (o.argv as string[])
        .find((word) => word.endsWith(".xml"))
        ?.replace(/^--junit-?xml=/, "");
      if (report !== undefined) writeFileSync(path.resolve(String(o.cwd), report), xml);
      return { code: 1, stdout: "FAILED tests/x.py::a", stderr: "" };
    }
    throw new Error(`unexpected exec ${cmd} ${JSON.stringify(o)}`);
  }) as never;
  try {
    const r = await buildProjectRoster({
      exec,
      repoRoot,
      wt,
      baseSha,
      issue: 2911,
      timeoutMs: 1_000,
      config: { test: "pytest -q {file}", testDir: "tests", testGlob: "*_test.ts" },
    });
    assert(
      r.status === "red" &&
        r.record?.baseSkipped === true &&
        r.record.baseTotal === 0 &&
        r.record.baseFailed.length === 0 &&
        projectRosterProblem(r.record) === undefined &&
        checkouts === 0 &&
        baseRuns === 0,
      `(names cap, direct roster) the full record loads and no base work was requested (${r.status}; ${String(r.status === "red" ? r.reason : "")}; ${String(checkouts)}/${String(baseRuns)})`,
    );
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
    rmSync(wt, { recursive: true, force: true });
  }
}

// The cap skip also wins over the command-shape fallbacks; below the cap those fallbacks still
// run the whole suite in the rows above.
for (const [name, verify] of [
  ["configured roster", { roster: "bash ./run-all.sh {dir} {report}" }],
  ["non-pytest runner", { test: "sh ./run-all.sh {file}" }],
] as [string, Record<string, string>][]) {
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const r = await gate(
    { "roster@head": { ...red, failing: manyIds(200), passing: ["t::green"] }, "full@head": red },
    { verify },
  );
  assert(
    r.baseAsk.asks === 0 && r.baseCheckouts === 0,
    `(${name} at the cap) no base invocation or checkout (${String(r.baseAsk.asks)}/${String(r.baseCheckouts)})`,
  );
}

// The all-fail shape retains the existing no-pass refusal; it is not a judged red.
{
  const many = ["a", "b", ...Array.from({ length: 198 }, (_, i) => `tests.t${String(i)}::test`)];
  const r = await gate({ "roster@head": { code: 1, failing: many } });
  assert(
    r.verify.verdict === "unknown" &&
      String(r.verify.reason).includes("not one test of the project roster passed at head") &&
      r.baseAsk.asks === 0 &&
      r.baseCheckouts === 0,
    `(names cap, no passing test) the no-pass refusal is unchanged (${String(r.verify.verdict)}: ${String(r.verify.reason).slice(0, 180)})`,
  );
}

// Skipping the roster base suite does not skip the edited pre-existing test's base-version leg.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const r = await gate(
    {
      "roster@head": { ...red, failing: manyIds(200), passing: ["t::green"] },
      "full@head": red,
    },
    {
      baseFiles: { "tests/retry_test.ts": "assert.equal(actual, expected);\n" },
      turn: { writes: { "tests/retry_test.ts": "assert.equal(actual, changed);\n" } },
    },
  );
  const control = await gate(
    {
      "roster@head": { ...red, failing: [FAILING_ID] },
      "full@head": red,
    },
    {
      baseFiles: { "tests/retry_test.ts": "assert.equal(actual, expected);\n" },
      turn: { writes: { "tests/retry_test.ts": "assert.equal(actual, changed);\n" } },
    },
  );
  const legs = (r.reloaded.legSeconds ?? {}) as Record<string, number>;
  assert(
    r.baseAsk.asks === 0 &&
      r.baseCheckouts === 0 &&
      r.runs.split(" ").filter((leg) => leg === "roster@head").length === 2 &&
      typeof legs.rosterEdited === "number" &&
      legs.rosterBase === undefined &&
      typeof r.rosterTimeouts.head[0] === "number" &&
      typeof r.rosterTimeouts.edited[0] === "number" &&
      typeof control.rosterTimeouts.base[0] === "number" &&
      r.rosterTimeouts.head[0] === control.rosterTimeouts.head[0] &&
      r.rosterTimeouts.edited[0] === control.rosterTimeouts.edited[0] &&
      control.rosterTimeouts.base[0] === control.rosterTimeouts.head[0] &&
      r.rosterTimeouts.base.length === 0,
    `(names cap, edited test) the edited base-version leg keeps its per-leg bound (${JSON.stringify(r.rosterTimeouts)} vs ${JSON.stringify(control.rosterTimeouts)})`,
  );
  const compact = r.reloaded.roster as { editedFiles?: string[] } | undefined;
  assert(
    Array.isArray(compact?.editedFiles) && compact.editedFiles.includes("tests/retry_test.ts"),
    "(names cap, edited test) the edited file is recorded",
  );
}

// A cap red never invents a newly-failing set from names truncated in the persisted record.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const many = Array.from(
    { length: 200 },
    (_, i) => `tests/t${String(i)}.py::test${"x".repeat(250)}${String(i)}`,
  );
  const r = await gate({
    "roster@head": { ...red, failing: many, passing: ["t::green"] },
    "full@head": red,
  });
  assert(
    r.verify.verdict === "red" &&
      r.verify.newlyFailing === undefined &&
      String(r.verify.reason).includes(CAP_SKIP) &&
      String(r.verify.reason).length <= 1200 &&
      r.baseAsk.asks === 0 &&
      r.baseCheckouts === 0,
    "(names cap, long ids) no newly-failing set is invented",
  );
}

// An infrastructure failure in the independent edited-file leg does not erase the cap judgement.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const r = await gate(
    {
      "roster@head": {
        ...red,
        failing: manyIds(200),
        passing: ["t::green"],
        edited: { killed: true },
      },
      "full@head": red,
    },
    {
      baseFiles: { "tests/retry_test.ts": "assert.equal(actual, expected);\n" },
      turn: { writes: { "tests/retry_test.ts": "assert.equal(actual, changed);\n" } },
    },
  );
  assert(
    r.runs.startsWith("roster@head roster@head") &&
      r.verify.verdict === "red" &&
      String(r.verify.reason).includes(CAP_SKIP) &&
      r.baseAsk.asks === 0 &&
      r.baseCheckouts === 0,
    `(names cap, edited leg failure) the cap red survives (${String(r.verify.verdict)}: ${String(r.verify.reason).slice(0, 180)})`,
  );
}

// The operator entry and both record jsdocs name the two base-skip meanings.
{
  const doc = readFileSync(new URL("../../docs/configuration.md", import.meta.url), "utf8");
  const fields = readFileSync(new URL("../src/lean-direct-fields.ts", import.meta.url), "utf8");
  const record = readFileSync(
    new URL("../src/lean/state-outcome-maps.ts", import.meta.url),
    "utf8",
  );
  assert(
    doc.includes(
      "`baseTotal` 0. When the deduped head failure list reaches the names cap, the base leg is skipped too",
    ),
    "(docs) verify.roster states the cap skip beside the green skip",
  );
  assert(
    fields.includes("its head run failed nothing, or its head failures reach the names") &&
      record.includes("the head run failed nothing, or its head failures reach the names cap"),
    "(docs) baseSkipped jsdoc states both skip meanings",
  );
}

cleanupRoots();
process.exit(failures());
