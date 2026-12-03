#!/usr/bin/env bun
/**
 * test-lean-direct-fold-prose — the direct fold keeps documentation whose name reads like a test.
 *
 * The defect (#2676): the fold's name rule reverted `docs/audit-spec.md`, and its directory rule
 * reverted `specs/a.md`. A run whose only change was such a file kept nothing and fell through to the
 * classic route, which cannot prove a red test for prose and hands back.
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
const KEPT = [
  "docs/audit-spec.md",
  "docs/spec-agent-surface-baseline.md",
  "docs/test-plan.mdx",
  "docs/api-tests.rst",
  "docs/spec.adoc",
  "docs/guide/testing.md",
  "specs/a.md",
  "specs/001-login/spec.md",
  "SPEC.MD",
];
/** Reverted by the release on both arms of the switch, and still reverted. */
const REVERTED = [
  "tests/audit-spec.md",
  "smoke-tests/audit-spec.md",
  "src/__tests__/audit-spec.md",
  "docs/fixtures/audit-spec.md",
  "src/__snapshots__/audit-spec.md",
  // A runner collects these spellings whatever the extension.
  "src/widget.test.md",
  "src/Button.spec.mdx",
  "docs/test_usage.rst",
  "docs/usage_test.md",
  // Not prose.
  "a.spec.ts",
  "docs/audit-spec.json",
  "docs/audit-spec.txt",
];
/** Reverted only by the complete-fix arm's directory rule, and still reverted there. */
const REVERTED_ON = [
  "tests/x.md",
  "test/x.md",
  "__tests__/note.md",
  "specs/helper.ts",
  "spec/fixtures/page.md",
  "spec/__snapshots__/page.md",
  "specs/testdata/page.md",
];
for (const arm of [undefined, "0"])
  await withEnv({ [SWITCH]: arm }, async () => {
    const on = arm === undefined;
    // `testDir: "."` matches no path prefix today (`./` never starts a repo-relative path), so only
    // the glob and the name rules judge there. The loader admits it; nothing here changes it.
    for (const loc of [{}, { testDir: ".", testGlob: "test_*.py" }]) {
      const at = `switch ${String(arm)}, ${JSON.stringify(loc)}`;
      for (const rel of KEPT)
        assert(directTestFileProblem(rel, loc) === undefined, `(1) ${rel} is kept (${at})`);
      for (const rel of REVERTED)
        assert(directTestFileProblem(rel, loc) !== undefined, `(1) ${rel} is reverted (${at})`);
      for (const rel of REVERTED_ON)
        assert(
          (directTestFileProblem(rel, loc) !== undefined) === on,
          `(1) ${rel} is judged as the release judged it (${at})`,
        );
    }
    // The project's own location comes first, whatever the extension, and in a source package root
    // the glob still does.
    const prose = { testDir: "specs", testGlob: "*-spec.md" };
    assert(
      directTestFileProblem("specs/a.md", prose) === "inside the project's test directory",
      `(1) a .md under the configured testDir is reverted (switch ${String(arm)})`,
    );
    for (const roots of [[], ["specs"]])
      assert(
        directTestFileProblem("docs/audit-spec.md", prose, roots) ===
          "matches the project's test name pattern",
        `(1) a .md the testGlob matches is reverted (switch ${String(arm)})`,
      );
    assert(
      directTestFileProblem("audit-spec.md", { testDir: ".", testGlob: "*-spec.md" }) ===
        "matches the project's test name pattern",
      `(1) testDir "." still applies the testGlob to a .md (switch ${String(arm)})`,
    );
  });

// ── Part 2: the direct step, through the real fold.
const ISSUE = 2779;
const ghDir = fakeGhDir(FRESH_SPEC_BODY);

/** Run one fresh direct step whose seat writes exactly `rel`. */
async function runWriting(rel: string): Promise<{ kind: string; files: string }> {
  const repository = originRepo({
    workJson: {
      version: 1,
      verify: {
        fast: "true",
        test: "sh {file}",
        roster: "sh roster.sh {report}",
        testDir: "tests",
        testGlob: "*.test.sh",
      },
    },
    files: { [FRESH_SRC_REL]: "export const retry = () => {};\n" },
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
    ...directDeps(true, repoRoot, ISSUE, ctx),
    exec: exec as never,
    ensureTree: (o) => ensureSpecifyWorktreeWithProvision(exec as never, o) as never,
    dispatch: (async (spec) => {
      put(spec.cwd as string, rel, "# Audit\n\nProse.\n");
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
    return { kind: outcome.kind, files };
  } finally {
    repository.dispose();
  }
}

await withEnv({ [SWITCH]: undefined }, async () => {
  for (const rel of ["docs/audit-spec.md", "specs/a.md"]) {
    const got = await runWriting(rel);
    assert(got.kind === "delivered", `(2) a run whose only change is ${rel} delivers (${got.kind})`);
    assert(got.files === rel, `(2) and the head holds exactly that file (${got.files})`);
  }
  for (const rel of ["tests/x.md", "__tests__/note.md"]) {
    const got = await runWriting(rel);
    assert(got.kind === "fell-through", `(2) a run that wrote only ${rel} ships nothing (${got.kind})`);
  }
});

console.log(failures() === 0 ? "✓ test-lean-direct-fold-prose" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
