#!/usr/bin/env bun
/**
 * A test red at the head is compared with the same test at the base (`lean/verify-roster-ids.ts`): the base
 * runs the files the reported tests are in, and each outcome is read by name out of its report.
 *
 * Every row runs with the strict stand-in of `lib/lean-pytest-gate.ts`, and again with the host's own
 * pytest when there is one. CI installs none, so there the second pass says that it was skipped.
 */
import { writeFileSync } from "node:fs";
import { execp } from "../src/exec.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { projectRosterProblem } from "../src/lean/state-outcome-maps.ts";
import { baseFilesFor } from "../src/lean/verify-roster-ids.ts";
import { buildProjectRoster } from "../src/lean/verify-roster.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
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
      // A red head is run once more after its base run; that run is not the base's.
      const ran = r.ran.filter((argv, i) => i === 0 || argv.includes("-roster-base"));
      const runs = want.runs ?? (want.asked === undefined ? 1 : 2);
      assert(
        ran.length === runs && (want.asked === undefined || want.asked.test(ran[runs - 1] ?? "")),
        `${label}: the base run's operands (${ran.slice(1).join(" | ")})`,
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
}
// A cap-skipped head also keeps the full record when the base file enumeration exceeds its cap.
{
  const generated = Object.fromEntries(
    Array.from({ length: 201 }, (_, i) => [
      `tests/test_${String(i).padStart(3, "0")}.py`,
      i < 200 ? holds("test_x") : "def test_ok():\n    pass\n",
    ]),
  );
  const base = { ...PLAIN, ...generated, "n.txt": "1" };
  const r = await gate(base, { ...base, "n.txt": "2" }, { prepared: true });
  const roster = r.v.projectRoster;
  assert(
    r.v.verdict === "red" &&
      r.ran.length === 1 &&
      roster?.baseSkipped === true &&
      roster.baseTotal === 0 &&
      roster.baseFailed.length === 0 &&
      roster.fileCount === 202 &&
      roster.files.length === 200 &&
      r.v.fullSatisfied === false,
    `(names cap + files cap) the skipped full record keeps its shape and runs no base (${JSON.stringify(r.v).slice(0, 240)})`,
  );
  assert(
    projectRosterProblem(roster) === undefined,
    `(names cap + files cap) the full record still loads (${JSON.stringify(roster).slice(0, 240)})`,
  );
}

// The raw head list, unlike a parsed JUnit report, can carry duplicates and blank names. Drive the
// roster with that list directly so the cap is proved over the deduped set, not over the fixture's
// already-deduplicated XML names.
{
  const { dir, cleanup } = tempGitRepo("roster-raw-dedupe");
  try {
    const baseSha = worktreeCommit(dir, { ...PLAIN, "tests/test_a.py": holds("test_x") });
    const wt = specifyWorktreePath(dir, 7);
    await execp("git", {
      argv: ["worktree", "add", "-q", "-b", "lean/issue-7", wt, baseSha],
      cwd: dir,
    });
    const run = async (failed: string[]) => {
      let runs = 0;
      let checkouts = 0;
      const exec: VerifyExec = async (cmd, o = {}) => {
        const argv = o.argv;
        if (cmd === "pytest") {
          runs++;
          const report = argv
            ?.find((word) => word.startsWith("--junitxml="))
            ?.replace(/^--junitxml=/, "");
          if (report !== undefined)
            writeFileSync(
              report,
              '<testsuite><testcase classname="tests.test_a" name="test_x"></testcase></testsuite>',
            );
          return { stdout: "", stderr: "" };
        }
        if (cmd === "git" && argv?.some((word, i) => word === "worktree" && argv[i + 1] === "add"))
          checkouts++;
        return execp(cmd, o);
      };
      const result = await buildProjectRoster({
        exec,
        repoRoot: dir,
        wt,
        baseSha,
        issue: 7,
        timeoutMs: 30_000,
        config: { test: "pytest -q {file}", testDir: "tests", testGlob: "test_*.py" },
        rerun: {
          head: { ran: true, passed: ["tests.test_a::test_x"], failed },
          unstable: "seed",
        },
      });
      return { result, runs, checkouts };
    };
    const distinct = Array.from({ length: 199 }, (_, i) => `tests.test_a::test${String(i)}`);
    const raw = [...distinct, ...distinct.slice(0, 6)];
    const narrow = await run(raw);
    assert(
      raw.length === 205 &&
        new Set(raw).size === 199 &&
        narrow.result.status === "red" &&
        narrow.runs === 1 &&
        narrow.checkouts === 1 &&
        !(
          "reason" in narrow.result &&
          narrow.result.reason.includes("base skipped: head failures reach the names cap")
        ),
      `(raw dedupe) 205 entries are 199 distinct ids and still narrow (${narrow.runs}/${narrow.checkouts})`,
    );
    const withBlanks = await run([...raw, "", " "]);
    assert(
      withBlanks.result.status === "red" &&
        withBlanks.runs === 1 &&
        withBlanks.checkouts === 1 &&
        !(
          "reason" in withBlanks.result &&
          withBlanks.result.reason.includes("base skipped: head failures reach the names cap")
        ),
      `(raw blank names) blank entries do not reach the cap (${withBlanks.runs}/${withBlanks.checkouts})`,
    );
    const blank = await run(["", " "]);
    assert(
      blank.result.status === "roster" &&
        blank.runs === 0 &&
        blank.checkouts === 0 &&
        blank.result.record.baseSkipped === true,
      `(blank-only head) dropping blanks keeps the head-green skip (${blank.runs}/${blank.checkouts})`,
    );
    const capped = await run([...distinct, "tests.test_a::test200"]);
    assert(
      capped.result.status === "red" &&
        capped.runs === 0 &&
        capped.checkouts === 0 &&
        "reason" in capped.result &&
        capped.result.reason.includes("base skipped: head failures reach the names cap"),
      `(raw cap) 200 distinct ids skip the base (${capped.runs}/${capped.checkouts})`,
    );
  } finally {
    cleanup();
  }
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
