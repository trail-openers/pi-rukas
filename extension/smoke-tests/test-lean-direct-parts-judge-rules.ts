#!/usr/bin/env bun
import path from "node:path";
import { readSuite } from "../src/lean-direct-parts-cargo.ts";
import { wiredJudge } from "../src/lean-direct-parts-judge.ts";
/**
 * test-lean-direct-parts-judge-rules — the rules of the Rust break judge that each has a case of its
 * own, beside `test-lean-direct-parts-judge.ts`, with the same fake cargo (`lib/lean-parts-judge-fake.ts`).
 *
 *  - (LEFT) the judge never takes more than the review has left: a run's timeout ends there, and a
 *    run still going then is killed and the row says the judge's time ended; the proof clock's
 *    `left` is what `stopped` counts down to;
 *  - (DOC LINE) a doc test is named without its line: a break that takes a line above the doc test
 *    that catches it is held by that doc test; two same-named ones go in line order;
 *  - (TRYBUILD) a rustc error in a test's captured output, with a report of the run, is a red, not a
 *    build that failed;
 *  - (NO RESULT) a test of the clean run with no result in a run with the break: not judged;
 *  - (NO PROBE TEST) a probe that ran no test at the clean head: not judged;
 *  - (THIRD) the breaks of a third package are not judged;
 *  - (PACKAGES) a probe that does not compile in the first package keeps nothing laid in the second;
 *  - (OTHER PACKAGE) a probe outside the package of the break: not judged;
 *  - (SHARED NAME) two probes of one package with one name: the second is not judged;
 *  - (ANCHOR) (NO PACKAGE) (TREE) an anchor not once in its file, a file in no package, a tree that
 *    could not be made: not judged;
 *  - (REPEAT) a probe that repeats the text to break takes no part of the break;
 *  - (DOLLAR) a `$&` in a probe is laid as written;
 *  - (REDS) a held row writes down every test red in both runs, and the record keeps them;
 *  - (STORE) the report is read from the store the workspace's nextest config names;
 *  - (REPORT) with no store named, the report is read below `<workspace root>/target/nextest`, where
 *    nextest writes it, though `CARGO_TARGET_DIR` is outside the workspace;
 *  - (STALE) the report is removed before every run, so a run that writes none never reads an
 *    earlier run's;
 *  - (ABSENT) a file the head has not is removed at the close, never left empty;
 *  - (SWITCH) with the land switch off the production judge runs nothing.
 */
import { directPartsField } from "../src/lean-direct-parts-record.ts";
import { directProofClock } from "../src/lean-direct-proof-clock.ts";
import { MIN_DEADLINE_GRACE_MS } from "../src/lean-step-bound.ts";
import { handoffAllowanceMs } from "../src/lean/deadline.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  FIXTURE,
  LIB,
  LIB_PATH,
  MIN,
  judge,
  nextest,
  plant,
  probe,
  show,
} from "./lib/lean-parts-judge-fake.ts";

const { assert, failures } = makeAssert();

const ADD = plant("add", "a + b", "a - b");
/** Red with the break `a - b`: the probe, and the package's own test. */
const caught = (text: string) => ({
  failed: text.includes("a - b") ? ["probe_add::t", "tests::adds"] : [],
});

// (LEFT)
{
  const ten = await judge([ADD], (text) => ({ ...caught(text), ms: 6 * MIN }), {
    left: () => 10 * MIN,
  });
  assert(
    nextest(ten.calls)[0]?.timeoutMs === 10 * MIN &&
      ten.rows[0]?.why === "plant time: the next run does not fit in what is left",
    `(LEFT) with 10 minutes left the clean run may take 10, and a second 6 does not start (${show(ten.rows)})`,
  );
  const long = await judge([ADD], () => ({ ms: 12 * MIN }), { left: () => 10 * MIN });
  assert(
    long.rows[0]?.why === "plant time: the judge's time ended during a run",
    `(LEFT) a run still going when the review's time ends is killed (${show(long.rows)})`,
  );
  const now = 1_000_000_000;
  const room = 7 * MIN;
  const ctx = (at: number) =>
    ({
      now: () => at,
      run: { deadlineMs: now + handoffAllowanceMs() + MIN_DEADLINE_GRACE_MS + room },
      steps: [{ state: "review", startedAt: now }],
    }) as never;
  const open = directProofClock(ctx(now), { minutes: 60 } as never);
  const shut = directProofClock(ctx(now + room), { minutes: 60 } as never);
  const own = directProofClock(ctx(now), { minutes: 5 } as never);
  assert(
    open.left() === room &&
      open.stopped() === undefined &&
      shut.left() === 0 &&
      shut.stopped() !== undefined &&
      own.left() === 5 * MIN,
    `(LEFT) the proof clock's left is what its stop counts down to (${open.left()}, ${shut.left()}, ${own.left()})`,
  );
}

// (DOC LINE)
{
  const SUM = plant(
    "add",
    "pub fn add(a: u32, b: u32) -> u32 {\n    a + b\n}",
    "pub fn add(a: u32, b: u32) -> u32 { a - b }",
  );
  const { rows } = await judge([SUM], (text) => {
    const broken = text.includes("a - b");
    // libtest sorts by name, so line 12 comes before line 9.
    const doc = broken
      ? "test src/lib.rs - sum (line 10) ... ok\ntest src/lib.rs - sum (line 7) ... FAILED\n"
      : "test src/lib.rs - sum (line 12) ... ok\ntest src/lib.rs - sum (line 9) ... ok\n";
    return { failed: broken ? ["probe_add::t"] : [], doc };
  });
  assert(
    rows[0]?.class === "held" && rows[0]?.why === "held by doc:src/lib.rs - sum",
    `(DOC LINE) a doc test keeps its name when a break takes a line above it (${show(rows)})`,
  );
}

// (TRYBUILD)
{
  const out =
    '--- STDERR: tehas-core::ui ---\nerror[E0277]: the trait bound is not satisfied\nerror: could not compile `tehas-core-tests` (bin "t") due to 1 previous error\n';
  const { rows } = await judge([ADD], (text) => ({
    ...caught(text),
    ...(text.includes("a - b") ? { out } : {}),
  }));
  const doc = readSuite(
    { code: 0, timedOut: false, out: "" },
    { code: 101, timedOut: false, out: `test src/lib.rs - sum (line 3) ... FAILED\n${out}` },
    '<testsuite><testcase classname="c" name="t"/></testsuite>',
  );
  assert(
    rows[0]?.class === "held" && doc.ran && doc.failed.has("doc:src/lib.rs - sum"),
    `(TRYBUILD) rustc's lines in a test's output, with a report, are a red (${show(rows)})`,
  );
}

// (NO RESULT) (NO PROBE TEST)
{
  const lost = await judge([ADD], (text) => ({
    ...caught(text),
    ...(text.includes("a - b") ? { missing: ["tests::adds"] } : {}),
  }));
  assert(
    lost.rows[0]?.why === "1 tests of the clean run gave no result with the break",
    `(NO RESULT) a clean run's test with no result: not judged (${show(lost.rows)})`,
  );
  const none = await judge([ADD], (text) => ({ ...caught(text), missing: ["probe_add::t"] }));
  assert(
    none.rows[0]?.why === "its probe ran no test at the clean head" &&
      nextest(none.calls).length === 1,
    `(NO PROBE TEST) a probe that ran no test at the clean head: not judged (${show(none.rows)})`,
  );
}

// Three packages of one workspace, each the same library.
const THREE: Record<string, string> = {
  "console/Cargo.toml": '[workspace]\nmembers = ["a", "b", "c"]\n',
  ...Object.fromEntries(
    ["a", "b", "c"].flatMap((x) => [
      [`console/${x}/Cargo.toml`, `[package]\nname = "pkg-${x}"\nversion = "0.1.0"\n`],
      [`console/${x}/src/lib.rs`, LIB],
    ]),
  ),
};
const inPkg = (x: string, word = x) =>
  plant(word, "a + b", "a - b", `console/${x}/src/lib.rs`, `console/${x}/src/lib.rs`);
const anyCaught = (text: string) => ({
  failed: text.includes("a - b")
    ? ["tests::adds", ...[...text.matchAll(/mod (probe_\w+)/g)].map((m) => `${m[1]}::t`)]
    : [],
});

// (THIRD) (PACKAGES) (OTHER PACKAGE)
{
  const three = await judge([inPkg("a"), inPkg("b"), inPkg("c")], anyCaught, { fixture: THREE });
  assert(
    three.rows[0]?.class === "held" &&
      three.rows[1]?.class === "held" &&
      three.rows[2]?.why === "a third package" &&
      !nextest(three.calls).some((c) => c.argv.includes("package(pkg-c)")),
    `(THIRD) the breaks of a third package are not judged (${show(three.rows)})`,
  );
  const bad = { ...inPkg("a"), probe: probe("a", "COMPILE_FAIL") };
  const two = await judge(
    [bad, inPkg("b")],
    (text, _n, _p, all) => (all.includes("COMPILE_FAIL") ? { compile: true } : anyCaught(text)),
    { fixture: THREE },
  );
  assert(
    two.rows[0]?.why === "the head with the probes laid in does not compile" &&
      two.rows[1]?.class === "held",
    `(PACKAGES) the first package's probe is gone before the second builds (${show(two.rows)})`,
  );
  const away = plant("a", "a + b", "a - b", "console/a/src/lib.rs", "console/b/src/lib.rs");
  const other = await judge([away], anyCaught, { fixture: THREE });
  assert(
    other.rows[0]?.why === "the probe is not in the package of the break",
    `(OTHER PACKAGE) a probe outside the break's package: not judged (${show(other.rows)})`,
  );
}

// (SHARED NAME) (ANCHOR) (NO PACKAGE) (TREE)
{
  const twin = plant("add", "a * 2", "a * 3");
  const shared = await judge([ADD, twin], caught);
  assert(
    shared.rows[0]?.class === "held" &&
      shared.rows[1]?.why === "two probes of the package share one name",
    `(SHARED NAME) the second probe of one name: not judged (${show(shared.rows)})`,
  );
  const anchored = await judge([{ ...ADD, probeBefore: "}" }], caught);
  assert(
    anchored.rows[0]?.why === "the probe's anchor is not once in its file",
    `(ANCHOR) an anchor not once in its file: not judged (${show(anchored.rows)})`,
  );
  const loose = plant("x", "1", "2", "tools/x.rs", "tools/x.rs");
  const nowhere = await judge([loose], caught, {
    fixture: { ...FIXTURE, "tools/x.rs": "fn x() -> u32 { 1 }\n" },
  });
  assert(
    nowhere.rows[0]?.why === "no Cargo package holds the file",
    `(NO PACKAGE) a file no package holds: not judged (${show(nowhere.rows)})`,
  );
  const shut = await judge([ADD], caught, { open: false });
  assert(
    shut.rows[0]?.why === "the plant tree could not be made" && shut.calls.length === 0,
    `(TREE) a tree that could not be made: not judged (${show(shut.rows)})`,
  );
}

// (REPEAT) (DOLLAR)
{
  const again = {
    ...ADD,
    probe: probe("add", "let (a, b) = (1, 2); assert_eq!(super::add(a, b), a + b);"),
  };
  const { rows, calls } = await judge([again], caught);
  const runs = nextest(calls);
  assert(
    rows[0]?.class === "held" &&
      runs
        .slice(1)
        .every(
          (c) => c.lib.includes("super::add(a, b), a + b);") && c.lib.split("a - b").length === 2,
        ),
    `(REPEAT) a probe that repeats the text to break keeps it, and the break lands once (${show(rows)})`,
  );
  const dollar = {
    ...plant("cash", "a * 2", "a * 3"),
    probe: probe("cash", 'let s = "$&"; assert!(!s.is_empty());'),
    probeBefore: "pub fn twice",
  };
  const paid = await judge([dollar], () => ({}));
  const lib = nextest(paid.calls)[0]?.lib ?? "";
  assert(
    lib.includes('let s = "$&";') && lib.indexOf("mod probe_cash") < lib.indexOf("pub fn twice"),
    `(DOLLAR) a $& in a probe is laid as written, before its anchor (${lib.slice(0, 160)})`,
  );
}

// (REDS)
{
  const { rows } = await judge([ADD], (text) => ({
    extra: ["tests::other"],
    failed: text.includes("a - b") ? ["probe_add::t", "tests::adds", "tests::other"] : [],
  }));
  const kept = directPartsField({ kind: "done", directParts: rows }, "review").directParts?.[0];
  const names = ["tehas-core::tests::adds", "tehas-core::tests::other"];
  assert(
    JSON.stringify(rows[0]?.reds) === JSON.stringify(names) &&
      JSON.stringify(kept?.reds) === JSON.stringify(names),
    `(REDS) every twice-red test is written down, and kept (${JSON.stringify(rows[0]?.reds)})`,
  );
}

// (STORE) (ABSENT)
{
  const store = {
    ...FIXTURE,
    "console/.config/nextest.toml": '[store]\ndir = "custom-store"\n',
  };
  const stored = await judge([ADD], caught, { fixture: store });
  assert(
    stored.rows[0]?.class === "held",
    `(STORE) the report is read where the config's store puts it (${show(stored.rows)})`,
  );
  const bare = Object.fromEntries(
    Object.entries(FIXTURE).filter(([rel]) => rel !== "console/.config/nextest.toml"),
  );
  const absent = await judge([ADD], caught, { fixture: bare });
  assert(
    absent.rows[0]?.class === "held" &&
      !("console/.config/nextest.toml" in absent.closedFiles) &&
      absent.closedFiles[LIB_PATH] === LIB,
    `(ABSENT) a config the head has not is removed at the close (${Object.keys(absent.closedFiles).join(", ")})`,
  );
}

// (REPORT) (STALE)
{
  const read = await judge([ADD], caught);
  const runs = nextest(read.calls);
  const target = runs[0]?.env.CARGO_TARGET_DIR ?? "";
  const cwd = runs[0]?.cwd ?? "";
  assert(
    read.rows[0]?.class === "held" &&
      runs.length === 3 &&
      target !== "" &&
      !target.startsWith(`${cwd}${path.sep}`) &&
      runs.every((c) => c.config.includes('path = "lean-plant-junit.xml"')),
    `(REPORT) the report is read at <workspace>/target/nextest/default/lean-plant-junit.xml with CARGO_TARGET_DIR outside the workspace (${show(read.rows)})`,
  );
  const none = await judge([ADD], (text) => (text.includes("a - b") ? { noReport: true } : {}));
  assert(
    nextest(none.calls).every((c) => !c.stale) &&
      none.rows[0]?.why.startsWith("nextest wrote no report") === true,
    `(STALE) no run starts with an earlier run's report, and a run that writes none reads none (${show(none.rows)})`,
  );
}

// (SWITCH)
{
  const saved = process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
  let calls = 0;
  const exec = (async () => {
    calls++;
    throw new Error("no git here");
  }) as never;
  const at = {
    repoRoot: "/nonexistent-lean-plant-root",
    scratch: "/nonexistent-lean-plant-root",
    head: "h".repeat(40),
    issue: 7,
    stop: () => undefined,
    left: () => Number.POSITIVE_INFINITY,
  };
  Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LEAN_DIRECT_LAND");
  const off = await wiredJudge(exec)([ADD], at);
  const offCalls = calls;
  process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
  const on = await wiredJudge(exec)([ADD], at).catch(() => []);
  if (saved === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LEAN_DIRECT_LAND");
  else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = saved;
  assert(
    off[0]?.why === "the land switch is off: no break is judged" &&
      offCalls === 0 &&
      calls > 0 &&
      on[0]?.why === "the plant tree could not be made",
    `(SWITCH) with the land switch off nothing runs; on, the judge runs (${show(off)}; ${offCalls} calls off, ${calls} on)`,
  );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-parts-judge-rules");
