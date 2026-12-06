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
  out?: string;
}
type Leg = "roster@head" | "roster@base" | "fast@head" | "full@head" | "full@base";

const ROSTER = "pytest -q --junitxml {report} {dir}";
const FULL = "pytest -q tests";

async function gate(
  answers: Partial<Record<Leg, Answer>>,
  verify: Record<string, string> = {},
): Promise<{
  runs: string;
  verify: Record<string, unknown>;
  reloaded: Record<string, unknown>;
}> {
  const seen: Leg[] = [];
  const exec = async (cmd: string, o: Record<string, unknown> = {}): Promise<unknown> => {
    if (cmd === "git") return gitExec(cmd, o);
    const argv = o.argv as string[] | undefined;
    const cwd = String(o.cwd);
    const kind = argv !== undefined ? "roster" : cmd === "lint" ? "fast" : "full";
    const leg = `${kind}@${cwd.endsWith("-base") ? "base" : "head"}` as Leg;
    seen.push(leg);
    const a = answers[leg] ?? {};
    const report = argv?.find((w) => w.endsWith(".xml"));
    if (report !== undefined && a.failing !== null)
      writeFileSync(
        path.resolve(cwd, report.replace(/^--junitxml=/, "")),
        `<testsuite>${["a", "b"]
          .map((n) =>
            a.failing?.includes(n)
              ? `<testcase classname="t" name="${n}"><failure/></testcase>`
              : `<testcase classname="t" name="${n}"/>`,
          )
          .join("")}</testsuite>`,
      );
    // Long enough that a leg that ran is told from one that did not.
    await new Promise((r) => setTimeout(r, 60));
    if (a.killed === true)
      throw Object.assign(new Error("killed"), { killed: true, timedOutKill: true, code: null });
    if (a.resolves === true) return { code: a.code, stdout: a.out ?? "", stderr: "" };
    if ((a.code ?? 0) !== 0)
      throw Object.assign(new Error("red"), { code: a.code, stdout: a.out ?? "", stderr: "" });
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
            test: "pytest -q {file}",
            roster: ROSTER,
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
      }),
  );
  const of = (steps: readonly { state: string; outcome?: unknown }[] | undefined) =>
    ((steps?.find((s) => s.state === "direct")?.outcome as Record<string, unknown> | undefined)
      ?.directVerify ?? {}) as Record<string, unknown>;
  return {
    runs: seen.join(" "),
    verify: of(ran.result.run.steps),
    reloaded: of(loadRun(ran.repoRoot, ON_ISSUE)?.steps),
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
    Object.keys(legs).join(" ") === "roster fast commands" &&
      (legs.roster ?? 0) > 0 &&
      (legs.fast ?? 0) > 0,
    `(green) seconds per leg that ran, reloaded from disk (${JSON.stringify(r.reloaded.legSeconds)})`,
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
  const r = await gate({ "roster@head": { ...red, failing: ["a"] }, "full@head": red });
  check(
    "new failure",
    r,
    "red",
    "roster@head roster@base fast@head full@head full@head full@base",
    false,
  );
  assert(r.verify.baseSkipped === false, "(new failure) the record says the base suite ran");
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
