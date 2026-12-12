#!/usr/bin/env bun
/**
 * test-lean-direct-fold-prose — the direct fold keeps documentation whose name reads like a test.
 *
 * The defect (#2676): the fold's name rule reverted `docs/audit-spec.md`. A run whose only change was
 * such a file kept nothing and fell through to the classic route, which cannot prove a red test for
 * prose and hands back.
 *
 * The exemption is by PLACE: prose in the repository root or under a documentation directory. A name alone cannot tell a document from test data (`specs/login.md` is a Gauge test).
 *
 * Part 1 asks the rule itself. Part 2 drives the real direct step: real git, the real fold and the
 * real gate, with only the model seat replaced by a writer of one file.
 */
import { directTestFileProblem } from "../src/lean-direct-fold.ts";
import { directDeps, directOutcome } from "../src/lean-direct-handler.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { ensureSpecifyWorktreeWithProvision } from "../src/lean/specify-tree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { FRESH_SPEC_BODY, FRESH_SRC_REL, put } from "./lib/lean-direct-fresh.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { fakeGhDir, originRepo, withStubForge } from "./lib/lean-seed-fixtures.ts";

const { assert, failures } = makeAssert();
const SWITCH = "PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX";

// ── Part 1: the rule.
/** Documents the release reverted by name on both arms; the complete-fix arm keeps them. */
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
/** Reverted by the release by name on both arms, and still reverted. */
const REVERTED = [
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
  // `.github/` is a protected path of the fold, so the document rule has no say there.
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
/** Reverted by the release only on the complete-fix arm (the directory rule), and still so. */
const REVERTED_ON = [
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
for (const arm of [undefined, "0"])
  await withEnv({ [SWITCH]: arm }, async () => {
    const on = arm === undefined;
    // `testDir: "."` is the prefix of no repo-relative path, so only the glob and name rules judge.
    for (const loc of [{}, { testDir: ".", testGlob: "test_*.py" }]) {
      const at = `switch ${String(arm)}, ${JSON.stringify(loc)}`;
      const reverted = (rel: string) => directTestFileProblem(rel, loc) !== undefined;
      for (const rel of KEPT)
        assert(reverted(rel) === !on, `(1) ${rel} is ${on ? "kept" : "reverted, as released"} (${at})`);
      for (const rel of REVERTED) assert(reverted(rel), `(1) ${rel} is reverted (${at})`);
      for (const rel of REVERTED_ON)
        assert(reverted(rel) === on, `(1) ${rel} is judged as the release judged it (${at})`);
      assert(!reverted("docs/guide/testing.md"), `(1) docs/guide/testing.md is kept (${at})`);
      assert(!reverted("docs/specs/a.md"), `(1) docs/specs/a.md is kept (${at})`);
    }
    // The project's own location comes first, in a documentation directory too.
    const prose = { testDir: "docs/cases", testGlob: "*-spec.md" };
    assert(
      directTestFileProblem("docs/cases/a.md", prose) === "inside the project's test directory",
      `(1) a .md under the configured testDir is reverted (switch ${String(arm)})`,
    );
    // The pattern scopes to the configured directories: outside them a file is judged by name,
    // never by the pattern — the document rule still exempts it on the complete-fix arm.
    for (const loc of [prose, { testDir: ".", testGlob: "*-spec.md" }])
      assert(
        directTestFileProblem("docs/audit-spec.md", loc) ===
          (on ? undefined : "its name reads as a test file"),
        `(1) a .md the testGlob matches OUTSIDE the test dirs is judged by name, not pattern (${JSON.stringify(loc)}, ${String(arm)})`,
      );
    // Inside the directories the pattern still answers, including in a package root the
    // directory rule exempts.
    assert(
      directTestFileProblem("docs/cases/audit-spec.md", prose) ===
        "inside the project's test directory",
      `(1) a .md matching the testGlob inside the test dir is reverted (${String(arm)})`,
    );
    assert(
      directTestFileProblem("docs/cases/audit-spec.md", prose, ["docs/cases"]) ===
        "matches the project's test name pattern",
      `(1) in a package-root testDir the pattern still judges (${String(arm)})`,
    );
    // A testDir that is also a source package root skips the directory answer, never the name rule.
    assert(
      directTestFileProblem("docs/audit-spec.md", { testDir: "docs", testGlob: "*.test.ts" }, [
        "docs",
      ]) !== undefined,
      `(1) a document in a package-root testDir is judged by name (switch ${String(arm)})`,
    );
  });

// ── Part 2: the direct step, through the real fold.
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
    exec: exec as never,
    ensureTree: (o) => ensureSpecifyWorktreeWithProvision(exec as never, o) as never,
    dispatch: (async (spec) => {
      put(spec.cwd as string, rel, "# Audit\n\nProse.\n");
      then(spec.cwd as string);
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
    const ahead = spawnGit(repoRoot, "rev-list", "--count", `lean/issue-${String(ISSUE)}`, "--not", base);
    return { kind: outcome.kind, files, ahead };
  } finally {
    repository.dispose();
  }
}

await withEnv({ [SWITCH]: undefined }, async () => {
  for (const rel of ["docs/audit-spec.md", "docs/test_plan.md", "packages/a/docs/test-plan.md", "SPEC.md"]) {
    const got = await runWriting(rel);
    assert(got.kind === "delivered", `(2) a run whose only change is ${rel} delivers (${got.kind})`);
    assert(got.files === rel, `(2) and the head holds exactly that file (${got.files})`);
  }
  for (const rel of ["tests/x.md", "__tests__/note.md", "packages/a/docs/fixtures/audit-spec.md"]) {
    const got = await runWriting(rel);
    assert(got.kind === "fell-through", `(2) a run that wrote only ${rel} ships nothing (${got.kind})`);
  }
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
  }
  const gaugeDoc = await runWriting("docs/audit-spec.md", {}, GAUGE);
  assert(gaugeDoc.kind === "delivered", `(2) a Gauge project's document ships (${gaugeDoc.kind})`);
});

console.log(failures() === 0 ? "✓ test-lean-direct-fold-prose" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
