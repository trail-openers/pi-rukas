#!/usr/bin/env bun
/**
 * The direct gate of a run without a setup file compares the project's own tests at the base and at the
 * head, by a pytest detected at the base commit (`lean/config-detect.ts`). Whatever cannot be compared is
 * `unknown` with its reason, never green.
 *
 * Real git repositories, the real executor and a small pytest that runs the test functions, writes the
 * report with pytest's own names (`tests.test_a::test_x`) and leaves a `__pycache__`, as pytest does.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { directVerifyOutcome } from "../src/lean-direct-verify.ts";
import { loadWorkConfig } from "../src/lean/config.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";
import { cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import { DRAFT } from "./lib/lean-unprepared-text.ts";

const { assert, failures } = makeAssert();
const bin = mkdtempSync(path.join(tmpdir(), "unprepared-suite-"));
const log = path.join(bin, "log");
writeFileSync(
  path.join(bin, "pytest"),
  `#!/usr/bin/env python3
import os, pathlib, re, sys
from unittest import SkipTest
args = [a for a in sys.argv[1:] if a != "-q"]
report = next((a.split("=", 1)[1] for a in args if a.startswith("--junitxml=")), None)
asked = [a for a in args if not a.startswith("--")]
open(${JSON.stringify(log)}, "a").write(" ".join([os.environ.get("GH_TOKEN", "-")] + sys.argv[1:]) + "\\n")
root = pathlib.Path.cwd()
files = []
for a in asked:
    p = root / a
    if not p.exists():
        if report: open(report, "w").write("<testsuites/>")
        sys.exit("ERROR: file or directory not found: " + a)
    files += [p] if p.is_file() else sorted({*p.rglob("test_*.py"), *p.rglob("*_test.py")})
cases, bad = [], 0
sys.path.insert(0, str(root))
for f in files:
    if ".worktrees" in f.relative_to(root).parts: continue
    (f.parent / "__pycache__").mkdir(exist_ok=True)
    (f.parent / "__pycache__" / "x.pyc").write_text("x")
    scope = {}
    exec(f.read_text(), scope)
    name = ".".join(f.relative_to(root).with_suffix("").parts)
    for test in [k for k in scope if k.startswith("test_")]:
        try:
            scope[test](); inner = ""
        except SkipTest:
            continue
        except AssertionError:
            inner = "<failure/>"; bad = 1
        cases.append(f'<testcase classname="{name}" name="{test}">{inner}</testcase>')
if report: open(report, "w").write("<testsuites>" + "".join(cases) + "</testsuites>")
sys.exit(bad)
`,
);
chmodSync(path.join(bin, "pytest"), 0o755);
// A PATH with git and no pytest.
const bare = path.join(bin, "bare");
mkdirSync(bare);
symlinkSync(Bun.which("git") ?? "", path.join(bare, "git"));

const T = "tests/test_a.py";
const suite = (x: string, y = "True") =>
  `from a import n\ndef test_x():\n    assert ${x}\ndef test_y():\n    assert ${y}\n`;
const PY = { "pytest.ini": "[pytest]\npythonpath = .\n", "a.py": "n = 1\n", [T]: suite("n == 1") };

/** The gate over `base` and, on the run's branch, `head`; `ran` is one line per runner start. */
async function gate(
  base: Record<string, string>,
  head: Record<string, string>,
  opts: { prepared?: boolean; env?: Record<string, string>; PATH?: string; body?: string } = {},
) {
  const { dir, cleanup } = tempGitRepo("unprepared-suite");
  const baseSha = worktreeCommit(dir, { README: "x\n", ...base });
  const wt = specifyWorktreePath(dir, 7);
  const branch = "lean/issue-7";
  await execp("git", { argv: ["worktree", "add", "-q", "-b", branch, wt, baseSha], cwd: dir });
  worktreeCommit(wt, { note: "the change\n", ...head });
  rmSync(log, { force: true });
  try {
    return await withEnv(
      { PATH: opts.PATH ?? `${bin}:${process.env.PATH ?? ""}`, GH_TOKEN: "secret", ...opts.env },
      async () => {
        const v = await directVerifyOutcome(
          {
            repoRoot: dir,
            issue: 7,
            run: { branch, baseSha, deadlineMs: undefined, notConfigured: opts.prepared !== true },
            now: Date.now,
            reserveMs: 0,
          },
          {
            exec: ((cmd: string, o: object) => execp(cmd, o)) as never,
            loadConfig: (root, sha) => loadWorkConfig(execp, root, sha),
            fetchIssueBody: async () => opts.body ?? "",
          },
        );
        const { stdout } = await execp("git", { argv: ["status", "--porcelain"], cwd: wt });
        const ran = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
        return { v, ran, dirt: stdout, said: `${v.verdict}: ${v.reason}` };
      },
    );
  } finally {
    cleanup();
  }
}

// ── a pytest project ───────────────────────────────────────────────────────────────────────────────
{
  const r = await gate(PY, { "a.py": "n = 2\n" });
  assert(
    r.v.verdict === "red" && JSON.stringify(r.v.newlyFailing) === '["tests.test_a::test_x"]',
    `the head breaks a test: red, and the test is named (${r.said})`,
  );
  assert(
    /detected from pytest\.ini, nobody confirmed it/.test(r.v.reason),
    `the reason names the source (${r.said})`,
  );
  assert(
    r.ran.length === 2 && r.ran.every((l) => l.startsWith("- ")),
    `one run at each side, neither sees the forge login (${r.ran.join(" | ")})`,
  );
  assert(r.dirt === "", `what the tests left behind is gone (${r.dirt})`);
}
{
  const r = await gate(PY, {});
  assert(
    r.v.verdict === "green" && r.v.projectRoster?.passed.length === 2 && r.ran.length === 1,
    `all is well: green on two named tests (${r.said})`,
  );
  assert(
    /the base was not run and a missing or skipped test is not seen/.test(r.v.reason),
    `and it says what it did not see (${r.said})`,
  );
  assert(r.dirt === "", "and the tree is clean");
}
{
  const r = await gate({ ...PY, [T]: suite("n == 1", "False") }, {});
  assert(
    r.v.verdict === "green" && r.ran.length === 2,
    `a failure the base has too, beside a pass: green (${r.said})`,
  );
  const root = await gate(
    { "conftest.py": "", "a.py": "n = 1\n", "test_a.py": suite("n == 1") },
    { "a.py": "n = 2\n" },
  );
  assert(root.v.verdict === "red", `tests outside tests/ are compared too (${root.said})`);
}

// ── pytest's two default names, a deleted or skipped test, and a criterion a detected run never runs ──
{
  // `*_test.py` is a test file too: its base version fails against the head code, so the record names it.
  const r = await gate(
    { "pytest.ini": "[pytest]\npythonpath = .\n", "a.py": "n = 1\n", "x_test.py": suite("n == 1") },
    { "a.py": "n = 2\n", "x_test.py": suite("True") },
  );
  assert(
    r.v.verdict === "green" &&
      /base version of 1 edited test file\(s\) fails: x_test\.py/.test(r.v.reason),
    `a change that breaks a.py and weakens x_test.py leaves the edited file on record (${r.said})`,
  );
}
// Beside one old failure (test_b) that the base has too, so the base run is made and names every test.
const OLD = { "tests/test_b.py": "def test_old():\n    assert False\n" };
{
  const r = await gate(
    { ...PY, ...OLD, "a.py": "n = 1\n" },
    { "a.py": "n = 2\n", [T]: "def test_y():\n    assert True\n" },
  );
  assert(
    r.v.verdict === "unknown" &&
      /passed at the base are not run at the head.*tests\.test_a::test_x/.test(r.v.reason),
    `a test that passed at the base and is gone at the head is unknown, with its name (${r.said})`,
  );
}
{
  const skipped =
    "import unittest\ndef test_x():\n    raise unittest.SkipTest('off today')\ndef test_y():\n    assert True\n";
  const r = await gate({ ...PY, ...OLD, "a.py": "n = 1\n" }, { "a.py": "n = 2\n", [T]: skipped });
  assert(
    r.v.verdict === "unknown" && /not run at the head.*tests\.test_a::test_x/.test(r.v.reason),
    `a module that breaks and skips itself, beside an old failure, is unknown (${r.said})`,
  );
}
{
  // The `[]` criteria guard (`lean-direct-verify.ts`): a detected run starts no command criterion of the spec.
  const marker = path.join(bin, "criterion-ran");
  const body = renderPiSpec({
    ...defaultSpec(),
    criteria: [
      { id: "AC1", text: "a marker is written", verify: "command", command: "criterion.sh" },
      { id: "AC2", text: "the tests pass", verify: "test" },
    ],
  });
  const r = await gate({ ...PY, "criterion.sh": `touch ${marker}\n` }, {}, { body });
  assert(
    !/criterion AC1/.test(r.said) && r.v.commandCriteria === undefined && !existsSync(marker),
    `a detected run starts no command criterion of the ticket (${r.said})`,
  );
}

// ── not verified, with the reason ──────────────────────────────────────────────────────────────────
const SCRIPT = JSON.stringify({ scripts: { test: "node --test" } });
const SLOW = { ...PY, [T]: "import time\ndef test_x():\n    time.sleep(60)\n" };
for (const [label, base, head, opts, says, runs] of [
  [
    "no test passes at the base",
    { ...PY, [T]: suite("False", "False") },
    { "a.py": "n = 2\n" },
    {},
    /no test passed at the base commit/,
    2,
  ],
  [
    "none at the base, one at the head",
    { ...PY, "a.py": "n = 0\n", [T]: suite("n == 1", "False") },
    { "a.py": "n = 1\n" },
    {},
    /no test passed at the base commit/,
    2,
  ],
  [
    "a Node project",
    { "package.json": SCRIPT },
    {},
    {},
    /package\.json gives no per-test names/,
    0,
  ],
  [
    "no runner",
    {},
    {},
    {},
    /no verify settings at the run's base.*no pytest signal and no package\.json/,
    0,
  ],
  ["a pyproject without pytest", { "pyproject.toml": "[project]\n" }, {}, {}, /names no pytest/, 0],
  [
    "both manifests",
    { ...PY, "package.json": SCRIPT },
    {},
    {},
    /both a Python and a Node manifest/,
    0,
  ],
  ["a runner only the head has", {}, PY, {}, /no pytest signal/, 0],
  [
    "no test file at the base",
    { "pytest.ini": "" },
    {},
    {},
    /no test file matching test_\*\.py/,
    0,
  ],
  ["pytest is not installed", PY, {}, { PATH: bare }, /could not be started/, 0],
  [
    "the clock cuts the run",
    SLOW,
    {},
    { env: { PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: "3000" } },
    /killed or timed out/,
    1,
  ],
] as [string, Record<string, string>, Record<string, string>, object, RegExp, number][]) {
  const r = await gate(base, head, opts);
  assert(
    r.v.verdict === "unknown" && says.test(r.v.reason),
    `${label}: unknown, with the reason (${r.said})`,
  );
  assert(
    r.ran.length === runs && r.dirt === "",
    `${label}: ${String(runs)} run(s), a clean tree (${r.ran.join(" | ")} ${r.dirt})`,
  );
  assert(
    runs === 0 || /the project's tests are not verified$/.test(r.v.reason),
    `${label}: said in words (${r.said})`,
  );
}

// ── a prepared project: its own command and location, its base asked by node id, no word of detection ──
{
  const verify = {
    full: "true",
    test: "pytest -q {file}",
    testDir: "tests",
    testGlob: "test_*.py",
  };
  const work = {
    ...PY,
    ".gitignore": "__pycache__\n",
    ".pi/work.json": JSON.stringify({ version: 1, verify }),
  };
  const ok = await gate(work, {}, { prepared: true });
  assert(
    ok.v.verdict === "green" && /every leg that ran passed at [0-9a-f]{40}$/.test(ok.v.reason),
    `prepared, all is well: the words it always had (${ok.said})`,
  );
  const broken = await gate(work, { "a.py": "n = 2\n" }, { prepared: true });
  assert(
    broken.ran[1]?.endsWith(" tests.test_a::test_x") === true &&
      !/detected|not verified/.test(broken.v.reason),
    `prepared, a broken test: the base is asked for it by name (${broken.ran.join(" | ")} ${broken.said})`,
  );
}

// ── the whole run: a comparison that could not be made ends as today, and is not tried again per round ──
{
  const rig = await unpreparedRig({
    files: { "pytest.ini": "", [T]: suite("True") },
    finding: {
      check: "check_new.sh",
      text: 'grep -q "a = 1" a.ts || { echo "AssertionError: a changed"; exit 1; }\n',
      command: "sh check_new.sh",
    },
    fix: "export const a = 1; // not 2\n",
  });
  const r = await rig.verb(DRAFT);
  const first = r.run.steps.find((s) => s.state === "direct")?.outcome?.directVerify;
  const review = r.run.steps.find((s) => s.state === "review")?.outcome;
  assert(
    r.code === 10 &&
      first?.verdict === "unknown" &&
      /report .* was not readable/.test(first.reason) &&
      rig.forge.read().draft,
    `a pytest that writes no report: not verified, still a draft (${r.walk} ${first?.reason})`,
  );
  assert(
    review?.directMoved?.gate === "unknown" && rig.ranProject().length === 1,
    `the review's fix is kept and the tests are not started again (${JSON.stringify(review?.directMoved)} ${rig.ranProject().join(" | ")})`,
  );
}

cleanupUnprepared();
cleanupRoots();
rmSync(bin, { recursive: true, force: true });
process.exit(failures());
