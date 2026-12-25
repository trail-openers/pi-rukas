#!/usr/bin/env bun
/**
 * The direct gate of a run without a setup file compares the project's own tests at the base and at the
 * head, by a pytest detected at the base commit (`lean/config-detect.ts`). Whatever cannot be compared is
 * `unknown` with its reason, never green.
 *
 * Real git repositories, the real executor and the stand-in pytest of `lib/lean-pytest-gate.ts`.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { renderPiSpec } from "../src/lean/spec.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { bare, cleanupPytest, gate } from "./lib/lean-pytest-gate.ts";
import { cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";
import { DRAFT } from "./lib/lean-unprepared-text.ts";

const { assert, failures } = makeAssert();
const T = "tests/test_a.py";
const suite = (x: string, y = "True") =>
  `from a import n\ndef test_x():\n    assert ${x}\ndef test_y():\n    assert ${y}\n`;
const SCRIPT = JSON.stringify({ scripts: { test: "node --test" } });
const PY = { "pytest.ini": "[pytest]\npythonpath = .\n", "a.py": "n = 1\n", [T]: suite("n == 1") };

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
  assert(/no result was compared with the base and a missing or skipped test does not turn this red/.test(r.v.reason), `and it says what it did not see (${r.said})`);
  assert(r.dirt === "", "and the tree is clean");
}
{
  const r = await gate({ ...PY, [T]: suite("n == 1", "False") }, {});
  assert(
    // The narrowed base also fails the head failure, so the whole base answers too: head, narrowed, whole.
    r.v.verdict === "green" && r.ran.length === 3,
    `a failure the base has too, beside a pass: green (${r.said})`,
  );
  const root = await gate(
    { "conftest.py": "", "a.py": "n = 1\n", "test_a.py": suite("n == 1") },
    { "a.py": "n = 2\n" },
  );
  assert(root.v.verdict === "red", `tests outside tests/ are compared too (${root.said})`);
}

{
  const both = { ...PY, "package.json": SCRIPT };
  const r = await gate(both, { "a.py": "n = 2\n" });
  assert(r.v.verdict === "red" && r.ran.length === 2, `a package.json beside a pytest project: compared (${r.said})`);
  const ok = await gate(both, { "a.py": "n = 1 \n", "web/app.ts": "x\n" });
  assert(
    ok.v.verdict === "green" && ok.v.ready?.doubts.includes("web/app.ts") === true && !ok.v.ready.doubts.includes("a.py"),
    `pytest says nothing of a changed source file in another language (${JSON.stringify(ok.v.ready)})`,
  );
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
// Beside one old failure (test_b) that the base has too, so a base run is made.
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
  // The `[]` criteria guard (`lean-direct-verify.ts`): a detected run starts no command criterion of the ticket.
  const dir = mkdtempSync(path.join(tmpdir(), "criterion-"));
  const marker = path.join(dir, "criterion-ran");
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
  rmSync(dir, { recursive: true, force: true });
}
// With no failure at the head no base run names a lost test, so the ready verdict doubts the changed test file.
for (const [label, head] of [
  ["one test of a file", { [T]: "def test_y():\n    assert True\n" }],
  ["a whole test file", { [T]: "" }],
] as [string, Record<string, string>][]) {
  const r = await gate({ ...PY, "tests/test_c.py": "def test_c():\n    pass\n" }, head);
  assert(
    r.v.verdict === "green" && r.v.ready?.doubts.includes(T) === true,
    `${label} is gone and nothing fails: the ready verdict doubts the file (${JSON.stringify(r.v.ready)})`,
  );
}

// ── not verified, with the reason ──────────────────────────────────────────────────────────────────
const SLOW = { ...PY, [T]: "import time\ndef test_x():\n    time.sleep(60)\n" };
for (const [label, base, head, opts, says, runs] of [
  [
    "no test passes at the base",
    { ...PY, [T]: suite("False", "False") },
    { "a.py": "n = 2\n" },
    {},
    /no test passed at the base commit/,
    3,
  ],
  [
    "none at the base, one at the head",
    { ...PY, "a.py": "n = 0\n", [T]: suite("n == 1", "False") },
    { "a.py": "n = 1\n" },
    {},
    /no test passed at the base commit/,
    3,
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
  ["a Node project with an unrelated pyproject", { "pyproject.toml": "[project]\n", "package.json": SCRIPT }, {}, {}, /names no pytest/, 0],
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
  assert(r.v.ready?.heldPaths.length === 0, `${label}: the changed paths are still read (${JSON.stringify(r.v.ready)})`);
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

// ── a prepared project: its own command and location, no word of detection ──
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
    broken.v.verdict === "red" &&
      broken.ran[1]?.endsWith("-base/tests/test_a.py") === true &&
      !/detected/.test(broken.v.reason),
    `prepared, a broken test: red, the base asked for its file (${broken.ran.join(" | ")} ${broken.said})`,
  );
}

// ── the whole run: a comparison that could not be made ends as today, and is not tried again ──
{
  const rig = await unpreparedRig({
    files: { "pytest.ini": "", [T]: suite("True") },
    finding: {
      check: "check_new.sh",
      text: 'grep -q "a = 1" a.ts || { echo "AssertionError: a changed"; exit 1; }\n',
      command: "sh check_new.sh",
    },
  });
  const r = await rig.verb(DRAFT);
  const first = r.run.steps.find((s) => s.state === "direct")?.outcome?.directVerify;
  assert(
    r.code === 10 &&
      first?.verdict === "unknown" &&
      /report .* was not readable/.test(first.reason) &&
      rig.forge.read().draft,
    `a pytest that writes no report: not verified, still a draft (${r.walk} ${first?.reason})`,
  );
  assert(rig.ranProject().length === 1, `the tests are not started again (${rig.ranProject().join(" | ")})`);
}

cleanupUnprepared();
cleanupRoots();
cleanupPytest();
process.exit(failures());
