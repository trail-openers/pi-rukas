/**
 * smoke-tests/test-lean-direct-complete-fix — the direct seat's complete-fix brief and its off arm.
 *
 * Bench data (pi-ab-bench campaign-6 panel, c12–c38) showed the lean builder ships less source than
 * plain pi on the tasks it loses, and the direct seat stops after one to five minutes without a test
 * of its own. Both briefs opened with "make the smallest change", and the direct seat was told not to
 * write a test file. With `PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX` on (the default), the direct brief
 * asks for a complete fix and lets the seat write and run its own tests. The fold still reverts every
 * test file, so the delivered head stays source only. Off (`"0"`), the brief is byte for byte the
 * release before it, read against a golden captured from that release.
 */
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execp } from "../src/exec.ts";
import { directSourceRoots, directTestFileProblem } from "../src/lean-direct-fold.ts";
import { directPrompt } from "../src/lean-direct-prompt.ts";
import { withEnv } from "./lib/env-scope.ts";

const SPEC = {
  problem: "The widget drops the last item.",
  criteria: [{ id: "AC1", text: "All items are kept.", verify: "test" as const }],
  size: "S" as const,
};

function both(): string {
  let out = "";
  for (const runner of [undefined, "pytest {file}"]) {
    out += directPrompt({
      issue: 7,
      spec: SPEC,
      worktree: "/w/lean-7",
      testRunner: runner,
      issueBody: "The widget drops the last item.",
    });
    out += "\n=====\n";
  }
  return out;
}

const GOLDEN = readFileSync(
  join(import.meta.dir, "fixtures/lean-direct/direct-prompt-off-arm.txt"),
  "utf8",
);

// (1) Off arm: the brief is the previous release's, byte for byte.
await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX: "0" }, async () => {
  assert.strictEqual(both(), GOLDEN, "the off arm must reproduce the previous release's brief");
});

// (2) On arm, by the variable's absence (the shipped default): a complete fix, self-tests allowed.
for (const value of [undefined, "", "1"]) {
  await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX: value }, async () => {
    const text = both();
    assert.ok(!/smallest change/i.test(text), `no "smallest change" with the switch ${value}`);
    assert.ok(!text.includes("Do not add or edit any test file"), "self-tests are allowed");
    assert.ok(/complete fix/i.test(text), "the brief asks for a complete fix");
    assert.ok(/tests of your own/i.test(text), "the seat is told to self-test");
    assert.ok(/Then write the implementation/.test(text), "implementation comes before tests");
    assert.ok(
      /find every place the behaviour lives/.test(text),
      "the seat locates the behaviour first",
    );
    assert.ok(/reverted/i.test(text), "the seat is told its test files are not shipped");
    assert.ok(
      text.includes("Change nothing the issue does not ask for"),
      "the no-scope-creep clause stays",
    );
    assert.ok(
      !text.includes("EXISTING tests, never to add new ones"),
      "the runner allows own tests",
    );
  });
}

// (3) The fold's backstop: the self-testing seat's test files are reverted even where the release's
// name rule misses them; off the switch the rule is the release's.
const NO_LOCATION = {};
const ROOT_LOCATION = { testDir: "." };
const SELF_TEST_PATHS = [
  "tests/conftest.py",
  "conftest.py",
  "tests/helpers.py",
  "tests/fixtures/data.json",
  "test/widget.js",
  "__tests__/Widget.js",
  "src/__snapshots__/widget.snap",
  "e2e/login.cy.ts",
];
await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX: undefined }, async () => {
  for (const loc of [NO_LOCATION, ROOT_LOCATION])
    for (const rel of SELF_TEST_PATHS)
      assert.ok(
        directTestFileProblem(rel, loc) !== undefined,
        `${rel} is reverted (${JSON.stringify(loc)})`,
      );
  for (const rel of ["src/widget.py", "pkg/testing_utils/core.py", "package.json"])
    assert.equal(directTestFileProblem(rel, NO_LOCATION), undefined, `${rel} is source`);
});
// (4) A configured test directory that is a SOURCE PACKAGE root at the base (a package marker in it):
// its source is kept and its tests are still reverted. A test directory with no marker, whatever its
// name, keeps the strict rule. Off the switch, the release's rule reverts everything in it.
const PACKAGE_ROOT = { testDir: "toqito", testGlob: "test_*.py" };
const E2E = { testDir: "e2e", testGlob: "*.spec.ts" };
const repo = mkdtempSync(join(tmpdir(), "lean-direct-roots-"));
const g = (...argv: string[]) => execFileSync("git", argv, { cwd: repo }).toString().trim();
g("init", "-q");
mkdirSync(join(repo, "toqito/state_props"), { recursive: true });
mkdirSync(join(repo, "e2e"), { recursive: true });
writeFileSync(join(repo, "toqito/__init__.py"), "");
writeFileSync(join(repo, "e2e/helpers.ts"), "export {};\n");
g("add", "-A");
g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
const base = g("rev-parse", "HEAD");
await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX: undefined }, async () => {
  const roots = await directSourceRoots(execp, repo, base, PACKAGE_ROOT);
  assert.deepEqual(roots, ["toqito"], "the package root is found by its marker");
  assert.deepEqual(await directSourceRoots(execp, repo, base, E2E), [], "e2e has no marker");
  for (const rel of ["toqito/state_props/entropy.py", "toqito/state_props/_utils.py"])
    assert.equal(
      directTestFileProblem(rel, PACKAGE_ROOT, roots),
      undefined,
      `${rel} is source in a package root`,
    );
  assert.ok(
    directTestFileProblem("toqito/state_props/entropy.py", PACKAGE_ROOT) !== undefined,
    "without the root's marker the strict rule stands",
  );
  for (const rel of [
    "toqito/state_props/tests/test_entropy.py",
    "toqito/conftest.py",
    "toqito/test_x.py",
  ])
    assert.ok(
      directTestFileProblem(rel, PACKAGE_ROOT, roots) !== undefined,
      `${rel} is still a test`,
    );
  for (const rel of ["e2e/helpers.ts", "e2e/fixtures/expected.json"])
    assert.ok(
      directTestFileProblem(rel, E2E, []) !== undefined,
      `${rel} stays reverted in a marker-less test dir`,
    );
});
await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX: "0" }, async () => {
  assert.deepEqual(
    await directSourceRoots(execp, repo, base, PACKAGE_ROOT),
    [],
    "off: no source roots",
  );
});
await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX: "0" }, async () => {
  assert.ok(
    directTestFileProblem("toqito/state_props/entropy.py", PACKAGE_ROOT) !== undefined,
    "off: the release's rule",
  );
  assert.equal(
    directTestFileProblem("tests/helpers.py", NO_LOCATION),
    undefined,
    "off: the release's rule",
  );
  assert.equal(
    directTestFileProblem("conftest.py", NO_LOCATION),
    undefined,
    "off: the release's rule",
  );
});

console.log("✓ test-lean-direct-complete-fix");
