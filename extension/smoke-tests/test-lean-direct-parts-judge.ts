#!/usr/bin/env bun
/**
 * test-lean-direct-parts-judge — the program judges each Rust break of the issue's parts by the
 * package's own tests, under the counted argv, with a fake cargo that writes recorded JUnit reports
 * and dep-info files (no real build runs here).
 *
 *  - (HELD) a test of the package red in both runs with the break, and green at the clean head, holds
 *    the part; (UNSEEN) with only the probe red, the part is unseen; both in one review;
 *  - (ARGV) the two commands are the settled ones, exactly, with no `--features`, from the workspace;
 *    the workspace's nextest config gains a JUnit report and keeps what it had;
 *  - (LAID) two breaks in one file that also holds their probes, and a third break in another file
 *    whose probe is laid in the first: the clean run sees every probe and no break, each run with a
 *    break sees every probe and that break alone, the head's bytes come back only at the close;
 *  - (TARGET) the plant tree builds into a target of its own, inside it, never the repo's or the
 *    review's;
 *  - (FLAKY) a test red in one run with the break only is not judged, and named;
 *  - (NOT SHOWN) a probe that stays green with the break: the fault was not shown to change behaviour;
 *  - (PROBE) a probe red at the clean head is not green there: not judged;
 *  - (COMPILE) a break that does not compile is not judged;
 *  - (NOT COMPILED) a break in a file the clean build did not compile is not judged, and never run;
 *  - (RED AT HEAD) no new red, but a test of the package red at the clean head: not judged;
 *  - (TIMEOUT) a run with the break that timed out is not judged; the production runner kills the
 *    whole process group on its timeout;
 *  - (TIME) the judge takes at most 20 minutes of the review: a run that does not fit is not started;
 *    the review's own clock stops every run;
 *  - (OTHER) a break outside Rust is not judged, and opens no tree;
 *  - (SWEEP) the review's sweep removes a plant tree an earlier review left;
 *  - (CARGO) the nearest manifest names the package under a workspace below the root; a config that
 *    names its own JUnit report keeps it; a doc test's red is a red of its own, and a package with no
 *    library has no doc tests.
 *
 * The rules each review finding added (time left, doc test names, compile lines, packages, laid
 * copies, the store, the switch) are in `test-lean-direct-parts-judge-rules.ts`; the fake cargo both
 * share is `lib/lean-parts-judge-fake.ts`.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { cargoPackageOf, readSuite, withJUnit } from "../src/lean-direct-parts-cargo.ts";
import { PLANT_TARGET, plantTree, rustJudgeIo } from "../src/lean-direct-parts-judge.ts";
import { sweepScratch } from "../src/lean-direct-proof-review-tree.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  CONFIG,
  FIXTURE,
  LIB,
  LIB_PATH,
  MIN,
  type Say,
  judge,
  nextest,
  plant,
  show,
} from "./lib/lean-parts-judge-fake.ts";

const { assert, failures } = makeAssert();

const ADD = plant("add", "a + b", "a - b");
const TWICE = plant("twice", "a * 2", "a * 3");
/** A break in another file, whose probe shares the first file with the other two. */
const MORE = plant("more", "{ 5 }", "{ 6 }", "console/core/src/more.rs");

// (HELD) (UNSEEN) (ARGV) (LAID) (TARGET)
{
  const { rows, calls, closed, tree, repoRoot } = await judge([ADD, TWICE, MORE], (lib) => ({
    failed: [
      ...(lib.includes("a - b") ? ["tests::adds", "probe_add::t"] : []),
      ...(lib.includes("a * 3") ? ["probe_twice::t"] : []),
      ...(lib.includes("{ 6 }") ? ["probe_more::t"] : []),
    ],
  }));
  assert(
    rows[0]?.class === "held" &&
      rows[0]?.why === "held by tehas-core::tests::adds" &&
      rows[0]?.package === "tehas-core",
    `(HELD) a test red in both runs holds the part (${show(rows)})`,
  );
  assert(
    rows[1]?.class === "unseen" && rows[1]?.package === "tehas-core" && rows[2]?.class === "unseen",
    `(UNSEEN) with the probe alone red, the part is unseen (${show(rows)})`,
  );
  const runs = nextest(calls);
  assert(
    runs.length === 7 &&
      calls.every(
        (c) =>
          JSON.stringify(c.argv) ===
            JSON.stringify(
              c.argv[0] === "nextest"
                ? [
                    "nextest",
                    "run",
                    "--locked",
                    "--no-fail-fast",
                    "--workspace",
                    "-E",
                    "package(tehas-core)",
                  ]
                : c.argv.includes("--no-run")
                  ? ["test", "--no-run", "--locked", "--workspace", "--message-format=json"]
                  : c.argv[0] === "locate-project"
                    ? ["locate-project", "--workspace", "--message-format", "plain"]
                    : ["test", "--doc", "--locked", "--no-fail-fast", "-p", "tehas-core"],
            ) && c.cwd === path.join(tree, "console"),
      ) &&
      !calls.some((c) => c.argv.some((a) => a.startsWith("--features"))) &&
      calls.filter((c) => c.argv.includes("--no-run")).length === 1,
    `(ARGV) the settled commands, exactly, from the workspace (${calls.map((c) => c.argv.join(" ")).join(" / ")})`,
  );
  assert(
    (runs[0]?.config ?? "").startsWith(CONFIG) &&
      (runs[0]?.config ?? "").includes('[profile.default.junit]\npath = "lean-plant-junit.xml"'),
    `(ARGV) the nextest config gains a JUnit report and keeps its own (${runs[0]?.config})`,
  );
  const has = (i: number, ...needles: string[]) =>
    needles.every((n) => (runs[i]?.lib ?? "").includes(n));
  const lacks = (i: number, ...needles: string[]) =>
    needles.every((n) => !(runs[i]?.lib ?? "").includes(n));
  assert(
    has(0, "mod probe_add", "mod probe_twice", "a + b", "a * 2") &&
      has(1, "mod probe_add", "mod probe_twice", "a - b", "a * 2") &&
      has(2, "mod probe_add", "mod probe_twice", "a - b", "a * 2") &&
      has(3, "mod probe_add", "mod probe_twice", "a + b", "a * 3") &&
      lacks(3, "a - b") &&
      has(4, "mod probe_add", "mod probe_twice", "a + b", "a * 3") &&
      [0, 1, 2, 3, 4, 5, 6].every((i) => has(i, "mod probe_more")) &&
      has(5, "a + b", "a * 2") &&
      has(6, "a + b", "a * 2"),
    "(LAID) every run keeps every probe; each run with a break holds that break alone",
  );
  assert(closed === LIB, `(LAID) the head's bytes come back at the close (${closed})`);
  const target = calls[0]?.env.CARGO_TARGET_DIR ?? "";
  assert(
    calls.every((c) => c.env.CARGO_TARGET_DIR === path.join(tree, PLANT_TARGET)) &&
      target.startsWith(`${tree}${path.sep}`) &&
      target !== path.join(tree, "console", "target") &&
      !target.startsWith(`${specifyWorktreePath(repoRoot, 7)}${path.sep}`),
    `(TARGET) the plant tree builds into its own target (${target})`,
  );
}

// (FLAKY)
{
  const { rows } = await judge([ADD], (lib, n) => ({
    failed: lib.includes("a - b") ? ["probe_add::t", ...(n === 0 ? ["tests::adds"] : [])] : [],
  }));
  assert(
    rows[0]?.class === "not-judged" &&
      rows[0]?.why === "red once, not again: tehas-core::tests::adds",
    `(FLAKY) red in one run only is not judged (${show(rows)})`,
  );
}

// (NOT SHOWN)
{
  const { rows } = await judge([ADD], () => ({ failed: [] }));
  assert(
    rows[0]?.class === "not-judged" &&
      rows[0]?.why === "the fault was not shown to change behaviour",
    `(NOT SHOWN) a probe green with the break: not judged (${show(rows)})`,
  );
}

// (PROBE)
{
  const { rows, calls } = await judge([ADD], () => ({ failed: ["probe_add::t"] }));
  assert(
    rows[0]?.why === "its probe is not green at the clean head" && nextest(calls).length === 1,
    `(PROBE) a probe red at the clean head: not judged, no run with the break (${show(rows)})`,
  );
}

// (COMPILE)
{
  const { rows } = await judge([ADD], (lib) => (lib.includes("a - b") ? { compile: true } : {}));
  assert(
    rows[0]?.class === "not-judged" && rows[0]?.why === "the break does not compile",
    `(COMPILE) a break that does not compile is not judged (${show(rows)})`,
  );
}

// (NOT COMPILED)
{
  const EXTRA = plant("extra", "{ 1 }", "{ 2 }", "console/core/src/extra.rs");
  const { rows, calls } = await judge([EXTRA], () => ({ failed: [] }));
  assert(
    rows[0]?.why === "the build did not compile the file of the break" &&
      nextest(calls).length === 1,
    `(NOT COMPILED) a file the build did not compile: not judged, never run (${show(rows)})`,
  );
}

// (RED AT HEAD)
{
  const { rows } = await judge([ADD], (lib) => ({
    failed: ["tests::adds", ...(lib.includes("a - b") ? ["probe_add::t"] : [])],
  }));
  assert(
    rows[0]?.class === "not-judged" &&
      rows[0]?.why === "1 tests of tehas-core are red at the clean head",
    `(RED AT HEAD) no new red with reds at the head: not judged (${show(rows)})`,
  );
}

// (TIMEOUT)
{
  const { rows } = await judge([ADD], (lib) => (lib.includes("a - b") ? { timedOut: true } : {}));
  assert(
    rows[0]?.why === "a run with the break timed out",
    `(TIMEOUT) a run with the break that timed out is not judged (${show(rows)})`,
  );
  // The production runner: a cargo that leaves a child behind is killed with its whole group.
  const bin = mkdtempSync(path.join(tmpdir(), "parts-judge-bin-"));
  const pidFile = path.join(bin, "pid");
  writeFileSync(path.join(bin, "cargo"), `#!/bin/sh\nsleep 30 &\necho $! > "${pidFile}"\nwait\n`);
  chmodSync(path.join(bin, "cargo"), 0o755);
  const run = await rustJudgeIo(execp).cargo(["nextest"], {
    cwd: bin,
    env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
    timeoutMs: 700,
  });
  await new Promise((r) => setTimeout(r, 300));
  const pid = Number(readFileSync(pidFile, "utf8"));
  let alive = true;
  try {
    process.kill(pid, 0);
  } catch {
    alive = false;
  }
  if (alive) process.kill(pid, "SIGKILL");
  assert(
    run.timedOut && !alive,
    `(TIMEOUT) the production runner kills the whole group (timedOut=${String(run.timedOut)}, child alive=${String(alive)})`,
  );
  rmSync(bin, { recursive: true, force: true });
}

// (TIME)
{
  const slow = (lib: string): Say => ({
    ms: 8 * MIN,
    failed: lib.includes("a - b") ? ["tests::adds", "probe_add::t"] : [],
  });
  const { rows, calls } = await judge([ADD, TWICE], slow);
  assert(
    nextest(calls).length === 2 &&
      rows.every((r) => r.why === "plant time: the next run does not fit in what is left"),
    `(TIME) at 8 minutes a run, 20 minutes hold the clean run and one run with a break (${show(rows)})`,
  );
  const stopped = await judge([ADD], slow, { stop: () => "review STEP stopped" });
  assert(
    stopped.rows[0]?.why === "plant time: review STEP stopped" &&
      stopped.calls.length === 0 &&
      stopped.opened === 0,
    `(TIME) the review's clock stops every run (${show(stopped.rows)})`,
  );
}

// (OTHER)
{
  const TS = { ...plant("ts", "a", "b"), file: "host/a.ts" };
  const { rows, opened } = await judge([TS], () => ({}));
  assert(
    rows[0]?.why === "only breaks in Rust are judged" && opened === 0,
    `(OTHER) a break outside Rust is not judged, and opens no tree (${show(rows)})`,
  );
}

// (SWEEP)
{
  const repoRoot = mkdtempSync(path.join(tmpdir(), "parts-sweep-"));
  execFileSync("git", ["init", "-q", repoRoot]);
  const stale = plantTree(repoRoot, 7);
  const other = plantTree(repoRoot, 8);
  for (const d of [stale, `${stale}.main`, other]) mkdirSync(d, { recursive: true });
  await sweepScratch({ exec: execp } as never, repoRoot, 7, Date.now());
  assert(
    !existsSync(stale) && !existsSync(`${stale}.main`) && existsSync(other),
    "(SWEEP) the review's sweep removes this issue's plant tree, and no other issue's",
  );
  rmSync(other, { recursive: true, force: true });
}

// (CARGO)
{
  const tree = mkdtempSync(path.join(tmpdir(), "parts-cargo-"));
  for (const [rel, text] of Object.entries(FIXTURE)) {
    mkdirSync(path.dirname(path.join(tree, rel)), { recursive: true });
    writeFileSync(path.join(tree, rel), text);
  }
  assert(
    JSON.stringify(cargoPackageOf(tree, LIB_PATH)) ===
      JSON.stringify({ name: "tehas-core", dir: "console/core", workspace: "console" }) &&
      cargoPackageOf(tree, "host/a.rs") === undefined,
    `(CARGO) the nearest manifest names the package, under its workspace (${JSON.stringify(cargoPackageOf(tree, LIB_PATH))})`,
  );
  rmSync(tree, { recursive: true, force: true });
  const own = '[profile.default.junit]\npath = "own.xml"\n';
  assert(
    JSON.stringify(withJUnit(own)) === JSON.stringify({ text: own, report: "default/own.xml" }),
    "(CARGO) a config that names its own JUnit report keeps it",
  );
  const junit = '<testsuite><testcase classname="tehas-core" name="tests::adds"/></testsuite>';
  const ok = { code: 0, timedOut: false, out: "" };
  const doc = (out: string, code = 101) => ({ code, timedOut: false, out });
  const red = readSuite(ok, doc("test src/lib.rs - add (line 3) ... FAILED\n"), junit);
  const none = readSuite(ok, doc("error: no library targets found in package `x`"), junit);
  assert(
    red.ran &&
      red.failed.has("doc:src/lib.rs - add") &&
      none.ran &&
      none.passed.size === 1 &&
      !readSuite(ok, doc("error: something else"), junit).ran,
    "(CARGO) a doc test's red is its own; no library is no doc test; doc tests that did not run are no run",
  );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-parts-judge");
