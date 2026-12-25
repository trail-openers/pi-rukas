#!/usr/bin/env bun
/**
 * A test red at the head is compared with the same test at the base (`lean/verify-roster-ids.ts`): the base
 * runs the files the reported tests are in, and each outcome is read by name out of its report.
 *
 * Every row runs with the strict stand-in of `lib/lean-pytest-gate.ts`, and again with the host's own
 * pytest when there is one. CI installs none, so there the second pass says that it was skipped.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { baseFilesFor } from "../src/lean/verify-roster-ids.ts";
import { buildProjectRoster } from "../src/lean/verify-roster.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { bin, cleanupPytest, gate } from "./lib/lean-pytest-gate.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

const { assert, failures } = makeAssert();
const work = (test: string) => ({
  ".gitignore": "__pycache__\n",
  ".pi/work.json": JSON.stringify({
    version: 1,
    verify: { test, testDir: "tests", testGlob: "test_*.py" },
  }),
  "tests/test_ok.py": "def test_ok():\n    pass\n",
  "n.txt": "1",
});
const PLAIN = work("pytest -q {file}");
/** A test function that holds while `n.txt` says 1. */
const holds = (name: string, indent = "", arg = "") =>
  `${indent}def ${name}(${arg}):\n${indent}    assert open("n.txt").read() == "1"\n`;
const PARAMS = ["a b", "x/y", "p::q", "[z]", "a.b"];
const params = `import pytest\n@pytest.mark.parametrize("v", ${JSON.stringify(PARAMS)})\n${holds("test_p", "", "v")}`;
const BREAK = { "n.txt": "2" };
const FAILS = "def test_new():\n    assert False\n";
const whole = /-base$/;

type Row = {
  /** Head failures the base passed, as the record names them; none is `[]`. */
  broke: string[];
  verdict?: string;
  says?: RegExp;
  /** The base run's operands, from its first path on; `undefined` is a base that was not run. */
  asked?: RegExp;
  /** How many runs the row makes (head, base); the excused-failure fallback makes a third. */
  runs?: number;
};
const rows: [string, Record<string, string>, Record<string, string>, Row][] = [
  [
    "a module-level test",
    { ...PLAIN, "tests/test_a.py": holds("test_x") },
    BREAK,
    { broke: ["tests.test_a::test_x"], asked: /-base\/tests\/test_a\.py$/ },
  ],
  [
    "test classes, one in another",
    {
      ...PLAIN,
      "tests/test_a.py": `class TestA:\n${holds("test_m", "    ", "self")}    class TestB:\n${holds("test_m", "        ", "self")}`,
    },
    BREAK,
    {
      broke: ["tests.test_a.TestA::test_m", "tests.test_a.TestA.TestB::test_m"],
      asked: /\/tests\/test_a\.py$/,
    },
  ],
  [
    "parameters with spaces, slashes, colons, brackets",
    { ...PLAIN, "tests/test_a.py": params },
    BREAK,
    { broke: PARAMS.map((v) => `tests.test_a::test_p[${v}]`), asked: /\/tests\/test_a\.py$/ },
  ],
  [
    "a nested package",
    {
      ...PLAIN,
      "pkg/__init__.py": "",
      "pkg/sub/__init__.py": "",
      "pkg/sub/test_n.py": holds("test_x"),
    },
    BREAK,
    { broke: ["pkg.sub.test_n::test_x"], asked: /\/pkg\/sub\/test_n\.py$/ },
  ],
  [
    "a directory with a dot",
    { ...PLAIN, "v1.2/test_d.py": holds("test_x") },
    BREAK,
    { broke: ["v1.2.test_d::test_x"], asked: /\/v1\.2\/test_d\.py$/ },
  ],
  [
    "one name in two files, one red at both sides",
    {
      ...PLAIN,
      "tests/test_a.py": holds("test_x"),
      "tests/test_b.py": "def test_x():\n    assert False\n",
    },
    BREAK,
    { broke: ["tests.test_a::test_x"], runs: 3, asked: whole },
  ],
  [
    "testpaths elsewhere",
    {
      ...PLAIN,
      "pytest.ini": "[pytest]\ntestpaths = src/checks\n",
      "src/checks/test_a.py": holds("test_x"),
    },
    BREAK,
    { broke: ["src.checks.test_a::test_x"], asked: /\/src\/checks\/test_a\.py$/ },
  ],
  // Names count from the rootdir, so no file is looked up and the whole suite answers.
  [
    "a rootdir in the command",
    { ...work("pytest -q --rootdir=tests {file}"), "tests/test_a.py": holds("test_x") },
    BREAK,
    { broke: ["test_a::test_x"], asked: whole },
  ],
  [
    "a second pytest.ini above the file",
    {
      ...PLAIN,
      "pytest.ini": "[pytest]\n",
      "sub/pytest.ini": "[pytest]\n",
      "sub/test_a.py": holds("test_x"),
    },
    BREAK,
    { broke: ["sub.test_a::test_x"], asked: whole },
  ],
  [
    "a module the head can no longer import",
    { ...PLAIN, "tests/test_a.py": `open("lib.txt").close()\n${holds("test_x")}`, "lib.txt": "x" },
    { "tests/test_a.py": `open("gone.txt").close()\n${holds("test_x")}` },
    { broke: ["tests.test_a"], asked: /\/tests\/test_a\.py$/ },
  ],
  [
    "red at both sides",
    { ...PLAIN, "tests/test_a.py": FAILS },
    BREAK,
    { verdict: "green", broke: [], runs: 3, asked: whole },
  ],
  [
    "a new test in an old file",
    { ...PLAIN, "tests/test_a.py": "def test_old():\n    pass\n" },
    { "tests/test_a.py": FAILS },
    {
      broke: [],
      says: /base run never ran: tests\.test_a::test_new .*did not break them/,
      asked: /\/tests\/test_a\.py$/,
    },
  ],
  [
    "a new test in a new file",
    PLAIN,
    { "tests/test_a.py": FAILS },
    { broke: [], says: /base run never ran: tests\.test_a::test_new/ },
  ],
  // The narrowed base runs test_a alone, so the file that sets up its state never runs there: the head failure
  // fails at the base too, and is charged to the base only after the whole base suite has run.
  [
    "a state another file sets up",
    {
      ...PLAIN,
      ".gitignore": "__pycache__\nready.txt\n",
      "tests/test_0setup.py": 'open("ready.txt", "w").write("1")\n',
      "tests/test_a.py":
        'import os\ndef test_x():\n    assert open("n.txt").read() == "1" and os.path.exists("ready.txt")\n',
    },
    BREAK,
    { broke: ["tests.test_a::test_x"], runs: 3, asked: whole },
  ],
  // A name over the record's bound is compared whole: cut to 200 characters first, it would match nothing at the base.
  [
    "a parametrized id over 200 characters, failing at both sides",
    {
      ...PLAIN,
      "tests/test_a.py": `import pytest\n@pytest.mark.parametrize("v", ["${"x".repeat(250)}"])\n${holds("test_p", "", "v")}`,
      "n.txt": "2",
    },
    { "n.txt": "2" },
    { verdict: "green", broke: [], runs: 3, asked: whole },
  ],
  [
    "a broken test beside a new one",
    { ...PLAIN, "tests/test_a.py": holds("test_x") },
    { ...BREAK, "tests/test_a.py": holds("test_x") + FAILS },
    {
      broke: ["tests.test_a::test_x"],
      says: /now fail: tests\.test_a::test_x —/,
      asked: /\/tests\/test_a\.py$/,
    },
  ],
];

const real = Bun.which("pytest") !== null;
for (const runner of real ? ["stand-in", "real pytest"] : ["stand-in"]) {
  for (const [label, base, head, want] of rows) {
    const r = await gate(base, head, { prepared: true, real: runner === "real pytest" });
    const broke = [...(r.v.newlyFailing ?? [])].sort();
    assert(
      r.v.verdict === (want.verdict ?? "red") &&
        JSON.stringify(broke) === JSON.stringify([...want.broke].sort()) &&
        (want.says ?? /./).test(r.v.reason),
      `${runner}, ${label}: ${want.verdict ?? "red"}, broken ${JSON.stringify(want.broke)} (${JSON.stringify(broke)} ${r.said})`,
    );
    if (runner === "stand-in") {
      const runs = want.runs ?? (want.asked === undefined ? 1 : 2);
      assert(
        r.ran.length === runs &&
          (want.asked === undefined || want.asked.test(r.ran[runs - 1] ?? "")),
        `${label}: the base run's operands (${r.ran.slice(1).join(" | ")})`,
      );
    }
  }
  const { ".pi/work.json": _, ...bare } = PLAIN;
  const r = await gate(
    { ...bare, "pytest.ini": "[pytest]\n", "tests/test_a.py": holds("test_x") },
    BREAK,
    { real: runner === "real pytest" },
  );
  assert(
    r.v.verdict === "red" && JSON.stringify(r.v.newlyFailing) === '["tests.test_a::test_x"]',
    `${runner}, a project without a setup file: the same answer (${r.said})`,
  );
  // pytest names a package it cannot collect by its directory, and no file has that name.
  const RAISES = 'raise RuntimeError("no")\n';
  const found = { ...bare, "pytest.ini": "[pytest]\n", "tests/test_a.py": holds("test_x"), "dev/rules/test_r.py": "def test_r():\n    pass\n" };
  for (const [label, base, head, verdict, broke] of [
    ["a conftest that raises at both sides", { "dev/rules/conftest.py": RAISES }, {}, "green", []],
    ["a conftest that raises at both sides, a broken test", { "dev/rules/conftest.py": RAISES }, BREAK, "red", ["tests.test_a::test_x"]],
    ["an __init__ that raises at both sides", { "dev/rules/__init__.py": RAISES }, {}, "green", []],
    ["a conftest that raises at the head only", { "dev/rules/conftest.py": "" }, { "dev/rules/conftest.py": RAISES }, "red", ["dev.rules"]],
    ["an __init__ that raises at the head only", { "dev/rules/__init__.py": "" }, { "dev/rules/__init__.py": RAISES }, "red", ["dev.rules.test_r"]],
    ["a new package that raises", {}, { "dev/new/conftest.py": RAISES, "dev/new/test_n.py": "def test_n():\n    pass\n" }, "red", []],
  ] as [string, Record<string, string>, Record<string, string>, string, string[]][]) {
    const p = await gate({ ...found, ...base }, head, { real: runner === "real pytest" });
    assert(
      p.v.verdict === verdict && JSON.stringify(p.v.newlyFailing ?? []) === JSON.stringify(broke),
      `${runner}, ${label}: ${verdict}, broken ${JSON.stringify(broke)} (${JSON.stringify(p.v.newlyFailing)} ${p.said})`,
    );
    if (verdict === "green")
      assert(
        p.v.ready?.idle === 1 && p.v.ready.doubts.join() === "note",
        `${runner}, ${label}: collected at neither side, so it protected nothing (${JSON.stringify(p.v.ready)})`,
      );
  }
  // A skipped test is a doubt unless the base skips it too and its file is as it was.
  const skips = (when: string) => `import pytest\ndef test_s():\n    if ${when}: pytest.skip("no")\ndef test_t():\n    pass\n`;
  const OFF = { "tests/test_s.py": skips("True") };
  for (const [label, base, head, idle, doubts] of [
    ["skipped at both sides", OFF, { "a.py": "" }, 1, []],
    ["skipped at both sides, a failure at both", { ...OFF, "tests/test_f.py": FAILS }, { "a.py": "" }, 1, []],
    ["skipped at the head only", { "tests/test_s.py": skips('open("n.txt").read() != "1"'), "src.py": "" }, BREAK, 0, ["n.txt", "tests.test_s::test_s"]],
    ["skipped at both sides, its file changed", OFF, { "tests/test_s.py": `${skips("True")}\n` }, 0, ["tests.test_s::test_s", "tests/test_s.py"]],
    ["skipped in a new file", {}, OFF, 0, ["tests.test_s::test_s", "tests/test_s.py"]],
    ["not collected at the base, skipped at the head", { "tests/test_s.py": `open("lib.py").close()\n${skips("True")}` }, { "lib.py": "" }, 0, ["tests.test_s::test_s"]],
  ] as [string, Record<string, string>, Record<string, string>, number, string[]][]) {
    const p = await gate({ ...bare, "pytest.ini": "[pytest]\n", ...base }, head, { real: runner === "real pytest" });
    const got = [...(p.v.ready?.doubts ?? [])].filter((d) => d !== "note").sort();
    assert(
      p.v.verdict === "green" && p.v.ready?.idle === idle && JSON.stringify(got) === JSON.stringify(doubts),
      `${runner}, ${label}: ${String(idle)} idle, doubts ${JSON.stringify(doubts)} (${JSON.stringify(p.v.ready)} ${p.said})`,
    );
    assert(p.v.baseSkipped === (label.includes("failure") ? false : true), `${runner}, ${label}: the record says whether the base answered for failures`);
  }
  // The base run that only the skipped test asked for cannot be made: the gate's answer stays as it was.
  const p = await gate({ ...bare, "pytest.ini": "[pytest]\n", ...OFF }, {}, {
    real: runner === "real pytest",
    setup: async (dir, _wt, bin) => {
      mkdirSync(path.join(dir, ".pi"), { recursive: true });
      writeFileSync(path.join(dir, ".pi/worktree-setup"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      return runner === "real pytest" ? (process.env.PATH ?? "") : `${bin}:${process.env.PATH ?? ""}`;
    },
  });
  assert(
    p.v.verdict === "green" && p.v.ready?.idle === 0 && p.v.ready.doubts.includes("tests.test_s::test_s"),
    `${runner}, skipped, and no base to ask: green with the doubt (${JSON.stringify(p.v.ready)} ${p.said})`,
  );
}
if (!real) console.log("- SKIPPED: no pytest on PATH, so no row ran with the real one");
{
  // The record holds the same name cut to its bound, so a host that reads it sees a name the record accepts.
  const r = await gate(
    {
      ...PLAIN,
      "tests/test_a.py": `import pytest\n@pytest.mark.parametrize("v", ["${"x".repeat(250)}"])\n${holds("test_p", "", "v")}`,
      "n.txt": "2",
    },
    { "n.txt": "2" },
    { prepared: true },
  );
  const recorded = r.v.projectRoster?.failed ?? [];
  assert(
    recorded.length === 1 &&
      recorded[0]?.length === 200 &&
      recorded[0].startsWith("tests.test_a::test_p["),
    `the record holds the failing id cut to 200 characters (${JSON.stringify(recorded.map((n) => n.length))})`,
  );
}

// The whole base suite takes the time the gate has left. With none left, the narrowed base run's failure is not
// excused by it: the roster is unknown and names the reason, instead of charging the head failure to the narrowed run.
{
  const { dir, cleanup } = tempGitRepo("roster-budget");
  const sha = worktreeCommit(dir, { ...PLAIN, "tests/test_a.py": holds("test_x"), "n.txt": "2" });
  const config = { test: "pytest -q {file}", testDir: "tests", testGlob: "test_*.py" };
  const old = process.env.PATH;
  process.env.PATH = `${bin}:${old ?? ""}`;
  const spent = await buildProjectRoster({
    exec: ((cmd: string, o: object) => execp(cmd, o)) as never,
    repoRoot: dir,
    wt: dir,
    baseSha: sha,
    issue: 7,
    timeoutMs: 60_000,
    config: config as never,
    remainingMs: () => 0,
  }).finally(() => {
    process.env.PATH = old;
  });
  assert(
    spent.status === "none" && /no time is left/.test(spent.reason),
    `no time left for the whole base: unknown, not excused by the narrowed run (${JSON.stringify(spent)})`,
  );
  cleanup();
}

// The base files a narrowed run asks for: a passing witness is one of them (an unconfirmed command needs it), and
// a template that moves the rootdir with `-c` or `--config-file` is asked as a whole suite, never by file.
{
  const { dir, cleanup } = tempGitRepo("pytest-names-files");
  const sha = worktreeCommit(dir, {
    "tests/test_a.py": "def test_x():\n    assert False\n",
    "tests/test_b.py": "def test_ok():\n    pass\n",
  });
  const exec = ((cmd: string, o: object) => execp(cmd, o)) as never;
  const ask = (test: string, passed: string[]) =>
    baseFilesFor({
      exec,
      repoRoot: dir,
      wt: dir,
      baseSha: sha,
      config: { test, testDir: "tests", testGlob: "test_*.py" } as never,
      failed: ["tests.test_a::test_x"],
      passed,
      skipped: [],
    });
  const witnessed = await ask("pytest -q {file}", ["tests.test_b::test_ok"]);
  assert(
    "files" in witnessed && witnessed.files?.includes("tests/test_b.py") === true,
    `a passing test at the base is the witness: its file is run too (${JSON.stringify(witnessed)})`,
  );
  const alone = await ask("pytest -q {file}", []);
  assert(
    "files" in alone && JSON.stringify(alone.files) === '["tests/test_a.py"]',
    `without a passing witness only the failing test's file is run (${JSON.stringify(alone)})`,
  );
  for (const test of ["pytest -c cfg.ini -q {file}", "pytest --config-file=cfg.ini -q {file}"]) {
    const whole = await ask(test, []);
    assert(
      !("files" in whole) || whole.files === undefined,
      `${test}: the whole suite answers, no file is asked (${JSON.stringify(whole)})`,
    );
  }
  cleanup();
}

cleanupPytest();
process.exit(failures());
