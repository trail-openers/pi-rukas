#!/usr/bin/env bun
/**
 * test-lean-direct-fold-prose — the direct fold keeps prose and reverts test files.
 *
 * Drives the real direct step through real git and the real fold, with only the model seat replaced
 * by a writer of one file. A run whose only change is a test falls through, and no test edit is
 * present in a commit.
 */
import { directTestFileProblem } from "../src/lean-direct-fold.ts";
import { directDeps, directOutcome } from "../src/lean-direct-handler.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import { DIRECT_FINISHER_LEAD } from "../src/lean-direct-prompt.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import {
  ensureSpecifyWorktreeWithProvision,
  specifyWorktreePath,
} from "../src/lean/specify-tree.ts";
import { FRESH_SPEC_BODY, FRESH_SRC_REL, put } from "./lib/lean-direct-fresh.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { fakeGhDir, originRepo, withStubForge } from "./lib/lean-seed-fixtures.ts";

const { assert, failures } = makeAssert();

// ── Part 1: test-side classification, used by attempts, the reference scan and the direct fold.
/** Documents that are not test-side. */
const KEPT = [
  "docs/audit-spec.md",
  "docs/spec-agent-surface-baseline.md",
  "docs/test_plan.md",
  "docs/running_tests.md",
  "docs/how_to_test.rst",
  "docs/spec.markdown",
  "docs/test-plan.asciidoc",
  "docs/api.spec.md",
  "docs/test-plan.mdx",
  "docs/spec.adoc",
  "docs/test.org",
  "Docs/audit-spec.md",
  "doc/audit-spec.md",
  "documentation/guide/audit-spec.md",
  "adr/0001-test-runner.md",
  "adrs/0001-test-runner.md",
  "rfc/0001-spec.md",
  "rfcs/0001-spec.md",
  "packages/a/docs/test-plan.md",
  "website/docs/test-plan.md",
  "architecture/decisions/0001-test-strategy.md",
  "src/docs/audit-spec.md",
  "SPEC.MD",
  "test-plan.md",
];
/** Test-side by name. */
const TEST_SIDE = [
  "testcases/markdown-spec.md",
  "golden/render-spec.md",
  "e2e/login-spec.md",
  "src/parser-test.md",
  "doctests/test-api.rst",
  "tests/audit-spec.md",
  "specs/001-login/spec.md",
  "specs/docs/audit-spec.md",
  "packages/a/spec/docs/audit-spec.md",
  "architecture/test-strategy.md",
  // `.github/` is protected by the fold independently of this classification.
  ".github/test-plan.md",
  // Test data around or inside a documentation directory.
  "packages/a/tests/docs/audit-spec.md",
  "packages/a/fixtures/docs/audit-spec.md",
  "packages/a/docs/fixtures/audit-spec.md",
  "docs/tests/fixtures/audit-spec.md",
  "docs/guide/__snapshots__/audit-spec.md",
  "docs/guide/snapshots/audit-spec.md",
  "docs/golden/audit-spec.md",
  "docs/doctests/test-api.rst",
  // Not prose.
  "a.spec.ts",
  "docs/audit-spec.json",
  "docs/audit-spec.txt",
  "test-notes.txt",
];
/** Test-side by directory or support name. */
const TEST_SIDE_ON = [
  "specs/login.md",
  "specs/a.md",
  "spec/data/input.md",
  "spec/golden/out.md",
  "spec/fixtures/page.md",
  "tests/x.md",
  "tests/README.md",
  "__tests__/note.md",
  "docs/tests/fixtures/page.md",
  // A test-support name is one, a document's place or not.
  "docs/login.cy.md",
];
{
  // `testDir: "."` is the prefix of no repo-relative path, so only the glob and name rules judge.
  for (const loc of [{}, { testDir: ".", testGlob: "test_*.py" }]) {
    const testSide = (rel: string) => directTestFileProblem(rel, loc) !== undefined;
    for (const rel of KEPT)
      assert(!testSide(rel), `(1) ${rel} is not test-side (${JSON.stringify(loc)})`);
    for (const rel of TEST_SIDE)
      assert(testSide(rel), `(1) ${rel} is test-side (${JSON.stringify(loc)})`);
    for (const rel of TEST_SIDE_ON)
      assert(
        testSide(rel),
        `(1) ${rel} is test-side by the directory rule (${JSON.stringify(loc)})`,
      );
    assert(!testSide("docs/guide/testing.md"), "(1) docs/guide/testing.md is not test-side");
    assert(!testSide("docs/specs/a.md"), "(1) docs/specs/a.md is not test-side");
  }
  // The project's own location comes first, in a documentation directory too.
  const prose = { testDir: "docs/cases", testGlob: "*-spec.md" };
  assert(
    directTestFileProblem("docs/cases/a.md", prose) === "inside the project's test directory",
    "(1) a .md under the configured testDir is test-side",
  );
  // The pattern scopes to the configured directories: outside them a file is judged by name, never by
  // the pattern — the document rule still exempts it.
  for (const loc of [prose, { testDir: ".", testGlob: "*-spec.md" }])
    assert(
      directTestFileProblem("docs/audit-spec.md", loc) === undefined,
      `(1) a .md the testGlob matches OUTSIDE the test dirs is judged by name, not pattern (${JSON.stringify(loc)})`,
    );
  // Inside the directories the pattern still answers, including in a package root the directory rule exempts.
  assert(
    directTestFileProblem("docs/cases/audit-spec.md", prose) ===
      "inside the project's test directory",
    "(1) a .md matching the testGlob inside the test dir is test-side",
  );
  assert(
    directTestFileProblem("docs/cases/audit-spec.md", prose, ["docs/cases"]) ===
      "matches the project's test name pattern",
    "(1) in a package-root testDir the pattern still judges",
  );
  // A testDir that is also a source package root skips the directory answer, never the name rule.
  assert(
    directTestFileProblem("docs/audit-spec.md", { testDir: "docs", testGlob: "*.test.ts" }, [
      "docs",
    ]) !== undefined,
    "(1) a document in a package-root testDir is judged by name",
  );
}

// ── The direct step, through the real fold.
const ISSUE = 2779;
const ghDir = fakeGhDir(FRESH_SPEC_BODY);

/** Where the plain scratch project keeps its tests. */
const LOCATION = { testDir: "tests", testGlob: "*.test.sh" };
/** A Gauge project: its executable specs are `specs/*.md`, and no test location is configured. */
const GAUGE = {
  "manifest.json": '{ "Language": "python", "Plugins": [] }\n',
  "specs/login.md": "# Login\n\n## Sign in\n* Open the page\n",
  "step_impl/login.py": "from getgauge.python import step\n",
};

/** Run one fresh direct step whose seat writes exactly `rel`. */
async function runWriting(
  rel: string,
  location: Record<string, string> = LOCATION,
  baseFiles: Record<string, string> = {},
  /** What the seat does after it wrote `rel`. */
  then: (wt: string) => void = () => {},
): Promise<{ kind: string; files: string; ahead: string }> {
  const repository = originRepo({
    workJson: {
      version: 1,
      verify: {
        fast: "true",
        test: "sh {file}",
        roster: "sh roster.sh {report}",
        ...location,
      },
    },
    files: { [FRESH_SRC_REL]: "export const retry = () => {};\n", ...baseFiles },
  });
  const { repoRoot } = repository;
  const exec = (cmd: string, o?: Record<string, unknown>) => gitExec(cmd, { ...(o ?? {}) });
  const base = spawnGit(repoRoot, "rev-parse", "main");
  const ctx: HandlerCtx = {
    repoRoot,
    issue: ISSUE,
    exec: exec as HandlerCtx["exec"],
    run: {
      issue: ISSUE,
      version: "test",
      state: "direct",
      baseSha: base,
      branch: "",
      models: {},
      counters: {
        buildAttempts: 1,
        challengeDone: false,
        reviewDone: false,
        ciFixUsed: false,
        repairsSpent: 0,
      },
      steps: [],
    } as unknown as HandlerCtx["run"],
    steps: [],
    stepKey: `${String(ISSUE)}:direct:1`,
    now: () => 1700000001000,
  };
  const deps: DirectStepDeps = {
    ...directDeps(true, repoRoot, ctx),
    review: undefined,
    exec: exec as never,
    ensureTree: (o) => ensureSpecifyWorktreeWithProvision(exec as never, o) as never,
    dispatch: (async (spec) => {
      // The first child writes; the finisher, which takes over its tree, changes nothing here.
      if (!spec.prompt.includes(DIRECT_FINISHER_LEAD)) {
        put(spec.cwd as string, rel, "# Audit\n\nProse.\n");
        // The history rewrite is the step's own seat's: only the run's tree is the run's branch.
        if (spec.cwd === specifyWorktreePath(repoRoot, ISSUE)) then(spec.cwd as string);
      }
      return {
        role: spec.role,
        ok: true,
        text: "done",
        toolUses: [],
        ms: 1,
        exitCode: 0,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
      };
    }) as DirectStepDeps["dispatch"],
    arm: () => ({ opts: {}, fired: () => undefined }) as never,
  };
  try {
    const outcome = await withStubForge(ghDir, () => directOutcome(ctx, deps));
    const files =
      outcome.kind === "delivered"
        ? spawnGit(repoRoot, "diff", "--name-only", base, String(outcome.directHead))
        : "";
    const ahead = spawnGit(
      repoRoot,
      "rev-list",
      "--count",
      `lean/issue-${String(ISSUE)}`,
      "--not",
      base,
    );
    return { kind: outcome.kind, files, ahead };
  } finally {
    repository.dispose();
  }
}

{
  for (const rel of [
    "docs/audit-spec.md",
    "docs/test_plan.md",
    "packages/a/docs/test-plan.md",
    "SPEC.md",
  ]) {
    const got = await runWriting(rel);
    assert(
      got.kind === "delivered",
      `(2) a run whose only change is ${rel} delivers (${got.kind})`,
    );
    assert(got.files === rel, `(2) and the head holds exactly that file (${got.files})`);
  }
  const testCases: Array<[string, Record<string, string>]> = [
    ["tests/existing.test.sh", { "tests/existing.test.sh": "#!/bin/sh\nexit 1\n" }],
    ["tests/new.test.sh", {}],
  ];
  for (const [rel, baseFiles] of testCases) {
    const got = await runWriting(rel, LOCATION, baseFiles);
    assert(got.kind === "fell-through", `(2) an edited or new test ${rel} is reverted (${got.kind})`);
    assert(got.files === "", `(2) the test edit is not kept in a commit (${got.files})`);
  }
  for (const rel of ["tests/x.md", "__tests__/note.md", "packages/a/docs/fixtures/audit-spec.md"]) {
    const got = await runWriting(rel);
    assert(got.kind === "fell-through", `(2) a test-only change ${rel} falls through (${got.kind})`);
    assert(got.files === "", `(2) the test-only edit ${rel} is not kept (${got.files})`);
  }
  const renamed = await runWriting(
    "tests/existing.test.sh",
    LOCATION,
    { "tests/existing.test.sh": "#!/bin/sh\nexit 1\n" },
    (wt) => {
      spawnGit(wt, "mv", "tests/existing.test.sh", "src/existing.sh");
    },
  );
  assert(
    renamed.kind === "fell-through" && renamed.files === "",
    `(AC2) a test-to-source rename is protected at both endpoints (${renamed.kind}, ${renamed.files})`,
  );
  const glob = await runWriting("test.*", LOCATION, {}, (wt) => {
    put(wt, "test.md", "# Keep this document.\n");
  });
  assert(
    glob.kind === "delivered" && glob.files === "test.md",
    `(AC2) a test path is literal, not a glob over a kept document (${glob.kind}, ${glob.files})`,
  );
  // A seat that rewrites history cannot be folded. Its commits must not outlive the attempt: a ticket that
  // `specify` then refuses would make the next start refuse too (`lean-refused-tree.ts`).
  const moved = await runWriting("src/a.ts", LOCATION, {}, (wt) => {
    spawnGit(wt, "checkout", "-q", "--orphan", "elsewhere");
    spawnGit(wt, "add", "-A");
    spawnGit(wt, "commit", "-q", "-m", "mine");
    spawnGit(wt, "branch", "-f", `lean/issue-${String(ISSUE)}`, "HEAD");
  });
  assert(
    moved.kind === "fell-through" && moved.ahead === "0",
    `(2) a fall-through leaves no local commit on the run's branch (${moved.kind}, ${moved.ahead})`,
  );
  // Gauge: an edited and a new executable spec are both tests, whatever their extension.
  for (const rel of ["specs/login.md", "specs/logout.md"]) {
    const got = await runWriting(rel, {}, GAUGE);
    assert(got.kind === "fell-through", `(2) Gauge's ${rel} is reverted (${got.kind})`);
    assert(got.files === "", `(2) Gauge's test edit ${rel} is not kept (${got.files})`);
  }
  const gaugeDoc = await runWriting("docs/audit-spec.md", {}, GAUGE);
  assert(gaugeDoc.kind === "delivered", `(2) a Gauge project's document ships (${gaugeDoc.kind})`);
}

console.log(failures() === 0 ? "✓ test-lean-direct-fold-prose" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
