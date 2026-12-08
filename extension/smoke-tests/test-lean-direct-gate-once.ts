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
import { writeFileSync } from "node:fs";
import path from "node:path";
import { buildDirectVerify, directVerifyProblem } from "../src/lean-direct-fields.ts";
import { execp } from "../src/exec.ts";
import { loadWorkConfig } from "../src/lean/config.ts";
import { loadRun } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { ON_ISSUE, ON_SPEC_BODY, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { SOURCE_WRITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    failed = 1;
  }
}

/** What one run of the project's command does. */
interface Answer {
  /** Exit status; 0 resolves. */
  code?: number;
  /** The executor RESOLVES with `code` instead of rejecting. */
  resolves?: boolean;
  /** The run is killed at its bound. */
  killed?: boolean;
  /** The report's failing tests; `a` and `b` are the suite. `null` writes no report. */
  failing?: string[] | null;
  /** A base leg whose report names `a`/`b` rather than the ids it was handed. */
  ids?: boolean;
  out?: string;
}
type Leg = "roster@head" | "roster@base" | "fast@head" | "full@head" | "full@base";

/** One narrowing shape: the ids the narrowed base run was ASKED to run, as its argv carries them. */
interface NarrowAsk {
  /** The runner words, in order, with the report pair removed by the harness. */
  operands: string[];
  /** The whole argv, so a row can see WHERE the ids sit beside the report flag. */
  argv: string[];
  /** The base checkout's own path, so a row can name where the ask ran. */
  baseTree: string;
  /** The report path the base ask's own `--junitxml` flag names. */
  baseReport: string;
  /** How many times the project's runner was asked in the base checkout. */
  asks: number;
}

/** The report pair the roster's own rendering appends; not part of a node id, so not an operand. */
const REPORT_WORD = /--junit-?xml=/;
/** A whole-suite ask: no node id anywhere in the argv, and the tree word still there. */
const WHOLE_SUITE = (argv: readonly string[]): boolean =>
  argv.length > 0 && !argv.some((w) => w.includes("::"));

/** The head run's red test, in the shape a pytest report names it. */
const FAILING_ID = "tests/t.py::a";
const FULL = "pytest -q tests";

async function gate(
  answers: Partial<Record<Leg, Answer>>,
  verify: Record<string, string> = {},
  /** A base-commit `.pi/worktree-setup` body, for the rows whose base checkout must be provisioned. */
  setupHook?: string,
): Promise<{
  runs: string;
  verify: Record<string, unknown>;
  reloaded: Record<string, unknown>;
  /** What the base checkout's runner was asked, once its report pair is taken out. */
  baseAsk: NarrowAsk;
}> {
  const seen: Leg[] = [];
  /** The argv of every call the stub answered, in the order it saw them. */
  const argvSeen: string[][] = [];
  const exec = async (cmd: string, o: Record<string, unknown> = {}): Promise<unknown> => {
    if (cmd === "git") return gitExec(cmd, o);
    const argv = o.argv as string[] | undefined;
    argvSeen.push(argv === undefined ? [cmd] : [...argv]);
    const cwd = String(o.cwd);
    const kind = argv !== undefined ? "roster" : cmd === "lint" ? "fast" : "full";
    const leg = `${kind}@${cwd.endsWith("-base") ? "base" : "head"}` as Leg;
    seen.push(leg);
    const a = answers[leg] ?? {};
    // A row that declares only the HEAD roster run is a red-head row: the base leg the gate then runs
    // is the same ask of the same project, so it answers with the head's answer — the report a real
    // runner writes is whatever it writes, and the row's assertion is about the ASK, not the verdict.
    // A row that names `roster@base` keeps its own answer, which is what the fallback and absent-at-
    // base rows do.
    const answered =
      leg === "roster@base" && answers[leg] === undefined ? (answers["roster@head"] ?? {}) : a;
    // The gate's own parse rule: a roster report names each test `classname::name`, so a row that
    // asks for a head failure hands the id in THAT shape — a row naming a bare `a` gets the same
    // test the gate sees as `t::a`.
    const gateNamed = (n: string): string => (n.includes("::") ? n : `t::${n}`);
    const report = argv?.find((w) => w.endsWith(".xml"));
    // A red roster row must be red in the REPORT, not only on the stream: the roster's verdicts come
    // from the report, so a row naming a failing id writes the `<testcase>` for that id — in the
    // `classname::name` shape the gate's own reader joins — beside the green ones it always names.
    const reported = (answered.failing ?? []).filter((n) => n.includes("::"));
    if (report !== undefined && answered.failing !== null) {
      // The narrowed base run is asked NODE IDS; its report names the id it was handed, in the shape
      // a pytest report splits it — the file in `classname`, the case in `name`.
      const names =
        leg === "roster@base" &&
        answered.ids !== true &&
        argv?.some((w) => w.includes("::")) === true
          ? (argv ?? []).filter((w) => !w.startsWith("-") && !w.endsWith(".xml") && w !== cwd)
          : ["a", "b", ...reported];
      const caseOf = (n: string): [string, string] => {
        const cut = n.lastIndexOf("::");
        return cut <= 0 ? ["t", n] : [n.slice(0, cut), n.slice(cut + 2)];
      };
      writeFileSync(
        path.resolve(cwd, report.replace(/^--junitxml=/, "")),
        `<testsuite>${names
          .map((n) => {
            const [classname, name] = caseOf(n);
            return answered.failing?.map(gateNamed).includes(n)
              ? `<testcase classname="${classname}" name="${name}"><failure/></testcase>`
              : `<testcase classname="${classname}" name="${name}"/>`;
          })
          .join("")}</testsuite>`,
      );
    }
    // Long enough that a leg that ran is told from one that did not.
    await new Promise((r) => setTimeout(r, 60));
    if (answered.killed === true)
      throw Object.assign(new Error("killed"), { killed: true, timedOutKill: true, code: null });
    if (answered.resolves === true)
      return { code: answered.code, stdout: answered.out ?? "", stderr: "" };
    if ((answered.code ?? 0) !== 0)
      throw Object.assign(new Error("red"), {
        code: answered.code,
        stdout: answered.out ?? "",
        stderr: "",
      });
    return { stdout: a.out ?? "", stderr: "" };
  };
  const ran = await withEnv(
    { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "1" },
    () =>
      runDirectCase({
        turns: [{ writes: SOURCE_WRITE }],
        directFirst: true,
        telemetryGate: {
          verify: {
            fast: "lint",
            full: FULL,
            // The default names NO `verify.roster`: the command the gate DERIVES from `verify.test`
            // is the one the narrowed base leg can be asked with, and `JSON.stringify` drops an
            // `undefined` key, so a row cannot fall back by naming the absent one.
            test: "pytest -q {file}",
            testGlob: "*_test.ts",
            ...verify,
          },
          testDir: "tests",
        },
        telemetry: {
          exec,
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
        ...(setupHook === undefined ? {} : { setupHook }),
      }),
  );
  const of = (steps: readonly { state: string; outcome?: unknown }[] | undefined) =>
    ((steps?.find((s) => s.state === "direct")?.outcome as Record<string, unknown> | undefined)
      ?.directVerify ?? {}) as Record<string, unknown>;
  // The base checkout's runner invocations: its argv per ask, so a row counts the asks and reads
  // what the last one carried.
  const baseAsks = seen
    .map((leg, i) => (leg === "roster@base" ? i : -1))
    .filter((i) => i >= 0)
    .map((i) => argvSeen[i] ?? []);
  const ask = baseAsks[0] ?? [];
  // The tree word and the report path the base ask carries: the report WORD ends in the report file
  // name too, so it is taken out before the tree is looked for.
  const treeWord = ask.find((w) => !REPORT_WORD.test(w) && w.endsWith("-base")) ?? "";
  const reportPath =
    ask
      .find((w) => REPORT_WORD.test(w))
      ?.replace(/^--junit-?xml=/, "") ?? `tree-missing-report`;
  return {
    runs: seen.join(" "),
    verify: of(ran.result.run.steps),
    /** The narrowed run's own base counts, from the record the step persisted — the compact roster
     *  (counts only) plus the measures the criteria name the split for. */
    roster: (of(ran.result.run.steps).directVerify ?? {}) as Record<string, unknown>,
    reloaded: of(loadRun(ran.repoRoot, ON_ISSUE)?.steps),
    baseAsk: {
      argv: ask,
      operands: ask.filter((w) => !REPORT_WORD.test(w) && w !== FULL.split(" ")[0]),
      baseTree: treeWord,
      baseReport: reportPath,
      asks: baseAsks.length,
    },
  };
}
type Row = Awaited<ReturnType<typeof gate>>;

/** Whether a reason says `full` was not run. */
const saysSkipped = (r: Row): boolean => String(r.verify.reason).includes("verify.full was not run");

/** One row: the verdict, the exact runs paid for, and whether the record and the reason claim the skip. */
function check(name: string, r: Row, verdict: string, runs: string, full: boolean | undefined) {
  assert(
    r.verify.verdict === verdict,
    `(${name}) verdict ${verdict} (got ${String(r.verify.verdict)}: ${String(r.verify.reason).replace(/\s*\n\s*/g, " | ").slice(0, 200)})`,
  );
  assert(r.runs === runs, `(${name}) runs: ${runs} (got ${r.runs})`);
  assert(
    r.verify.fullSatisfied === full,
    `(${name}) fullSatisfied ${String(full)} (got ${String(r.verify.fullSatisfied)})`,
  );
  assert(
    saysSkipped(r) === (full === true) && (r.verify.fullSatisfiedBy !== undefined) === (full === true),
    `(${name}) the reason and fullSatisfiedBy name a skip exactly when there was one`,
  );
}

// A green suite is paid for once, and the fields that say so survive the state file.
{
  const r = await gate({});
  check("green", r, "green", "roster@head fast@head", true);
  assert(r.verify.baseSkipped === true, "(green) the record says the base suite did not run");
  const legs = (r.reloaded.legSeconds ?? {}) as Record<string, number>;
  assert(
    // The roster's own figures are the split three plus the combined one every reader wrote before
    // the split; `rosterBase` is absent because a green head pays no base leg at all.
    Object.keys(legs).sort().join(" ") === "commands fast roster rosterEdited rosterHead" &&
      (legs.roster ?? 0) > 0 &&
      (legs.rosterHead ?? 0) > 0 &&
      (legs.fast ?? 0) > 0 &&
      // The command leg had nothing to run in these rows and the leg clock rounds to hundredths, so
      // it reads 0 — but it is NAMED, because a leg that started is named whatever it cost.
      legs.commands === 0,
    `(green) seconds per leg that ran, reloaded from disk (${JSON.stringify(r.reloaded.legSeconds)})`,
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
  const identical = await gate({}, { roster: same, full: same });
  check("identical", identical, "green", "roster@head fast@head", true);
  assert(
    identical.reloaded.fullSatisfiedBy === "identical" &&
      !String(identical.verify.reason).includes("a different command"),
    `(identical) (${String(identical.reloaded.fullSatisfiedBy)}: ${String(identical.verify.reason)})`,
  );
}

// An executor that RESOLVES with a non-zero code did not exit 0 either.
{
  const r = await gate({
    "roster@head": { resolves: true, code: 1, out: "FAILED: coverage 71 is below the 80 floor" },
  });
  check("roster resolved 1", r, "green", "roster@head fast@head full@head", false);
}

// A test that passed at the base and fails at head is red, and the tier still runs.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const r = await gate({ "roster@head": { ...red, failing: [FAILING_ID] }, "full@head": red });
  // The roster's head run names ONE failing test, so the base leg is narrowed to its node id and the
  // gate never pays for the suite a second time — the saving this chore is for.
  check(
    "new failure",
    r,
    "red",
    "roster@head roster@base fast@head full@head full@head full@base",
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
      !r.baseAsk.argv[1].includes("::"),
    `(narrowed) the ask is the roster's command with the failing node id appended (${JSON.stringify(r.baseAsk.argv)})`,
  );
  assert(
    r.baseAsk.argv.some((w) => REPORT_WORD.test(w)) &&
      r.baseAsk.argv.some((w) => w.endsWith("-base")),
    `(narrowed) the ask keeps the roster's own report pair and tree (${JSON.stringify(r.baseAsk.argv)})`,
  );
  const legs = (r.reloaded.legSeconds ?? {}) as Record<string, number>;
  assert(
    (legs.roster ?? 0) > 0 &&
      (legs.rosterHead ?? 0) > 0 &&
      (legs.rosterBase ?? 0) > 0,
    `(narrowed) a head-red record names a head figure and a base figure (${JSON.stringify(r.reloaded.legSeconds)})`,
  );
  assert(
    r.verify.baseSkipped === false,
    "(narrowed) the record still says the base leg ran",
  );
  const roster = r.roster;
  assert(
    // The narrowed base run named only the id it was handed, so the record's base figures are THAT
    // run's own: it names the failing id and its total is the count the narrowed run reported, not a
    // whole-suite total and not the number of ids the gate asked for.
    isCount(roster.baseTotal) &&
      roster.baseTotal >= 1 &&
      roster.baseTotal < 3 &&
      Number(r.verify.baseFailedCount ?? -99) <= roster.baseTotal,
    `(narrowed) the base counts are the narrowed run's own (${JSON.stringify(roster)})`,
  );
}

// A head id the base never named is `unexplained` the same way whether the base was run whole or
// narrowed: the narrowed ask cannot invent a passing verdict for a test it does not hold.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const r = await gate({
    "roster@head": { ...red, failing: [FAILING_ID] },
    "roster@base": { ids: true, failing: [FAILING_ID] },
    "full@head": red,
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
    { roster: "bash ./run-all.sh {dir} {report}" },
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
    (legs.rosterHead ?? 0) > 0 && (legs.rosterBase ?? 0) > 0,
    `(explicit roster) the whole-suite base leg says its own figure (${JSON.stringify(whole.reloaded.legSeconds)})`,
  );
}

// #2893, fallback 2 (a runner that is not pytest): the derived template may hand ids to nothing, so
// the base leg stays the project's own whole-suite command.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const notPytest = await gate(
    { "roster@head": { ...red, failing: [FAILING_ID] }, "full@head": red },
    { test: "sh ./run-all.sh {file}" },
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

// #2893, fallback 3 (an id the template cannot express as an ask): any doubt about any id sends the
// whole base leg back to the suite, so no partial ask is ever recorded.
{
  const red = { code: 1, out: "FAILED tests/x.py::a" };
  const doubtful = await gate({
    "roster@head": { ...red, failing: [FAILING_ID, "a name with spaces"] },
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

// A roster over one directory never answers for a `full` over the tree.
{
  const r = await gate(
    { "full@head": { code: 1, out: "FAILED tests/y.py::z" } },
    { roster: "pytest -q unit --junitxml {report} {dir}", full: "pytest -q" },
  );
  check("narrower roster", r, "red", "roster@head fast@head full@head full@head full@base", false);
}

// A roster nobody read to the end leaves `full` to run, and the verdict stays `unknown`.
for (const [name, a] of [
  ["killed roster", { killed: true }],
  ["unreadable roster", { failing: null }],
] as [string, Answer][]) {
  const r = await gate({ "roster@head": a });
  check(name, r, "unknown", "roster@head fast@head full@head", undefined);
  assert(r.verify.baseSkipped === undefined, `(${name}) no roster, so no claim about its base leg`);
}

// A killed tier beside a covering roster is still a refusal.
{
  const r = await gate({ "fast@head": { killed: true } });
  check("killed fast", r, "unknown", "roster@head fast@head", true);
}

// The roster reader accepts a non-zero exit whose report names no failure when the stream prints one
// (a coverage floor, a session-scoped check). `full` is the leg that reads the exit status, so it runs.
{
  const red = { code: 1, out: "FAILED: coverage 71 is below the 80 floor" };
  const r = await gate({ "roster@head": red, "full@head": red });
  check(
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
  check(
    "red at base too",
    r,
    "red",
    "roster@head roster@base fast@head full@head full@head full@base",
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
process.exit(failed);
