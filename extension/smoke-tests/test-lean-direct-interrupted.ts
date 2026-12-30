#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-direct-interrupted — a direct step entered again after a killed visit continues its work,
 * and the first child's share of the time never exceeds what one child alone would get.
 *
 * The killed visit is stated in git's own terms, because a rig cannot cut inside the step: an open visit, and its
 * work uncommitted on the tree, or in a commit of its own, or only on the private ref while the tree holds a stray
 * file (a finisher cut inside a `git stash`). The real handler then runs over the real git tree. No `pi`, no model, no forge.
 */
import { directDeps, directOutcome, sharedDeadline } from "../src/lean-direct-handler.ts";
import { DIRECT_FINISHER_LEAD } from "../src/lean-direct-prompt.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import { leanStepBound } from "../src/lean-step-bound.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { openVisit, saveWork } from "../src/lean/keep-work.ts";
import {
  ensureSpecifyWorktreeWithProvision,
  specifyWorktreePath,
} from "../src/lean/specify-tree.ts";
import { FRESH_SPEC_BODY, FRESH_SRC_REL, put } from "./lib/lean-direct-fresh.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { fakeGhDir, originRepo, withStubForge } from "./lib/lean-seed-fixtures.ts";

const { assert, failures } = makeAssert();
const REISSUE = 2779;
const BASE_SOURCE = "export const retry = () => {\n  throw new Error('x');\n};\n";
const EDITED = "export const retry = () => 2; // the dispatch's own work\n";
const REPO_WORK_JSON = {
  version: 1,
  verify: {
    fast: "true",
    test: "sh {file}",
    roster: "sh roster.sh {report}",
    testDir: "tests",
    testGlob: "*.test.sh",
  },
};
for (const held of ["on the tree", "in a commit", "only on the ref"]) {
  const repository = originRepo({
    workJson: REPO_WORK_JSON,
    files: { [FRESH_SRC_REL]: BASE_SOURCE },
  });
  const repoRoot = repository.repoRoot;
  const base = spawnGit(repoRoot, "rev-parse", "main");
  const wt = specifyWorktreePath(repoRoot, REISSUE);
  const ghDir = fakeGhDir(FRESH_SPEC_BODY);

  const ctx = (): HandlerCtx => ({
    repoRoot,
    issue: REISSUE,
    exec: ((cmd: string, o?: Record<string, unknown>) =>
      gitExec(cmd, { ...(o ?? {}) })) as HandlerCtx["exec"],
    run: {
      issue: REISSUE,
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
    stepKey: `${String(REISSUE)}:direct:0`,
    now: () => 1700000001000,
  });

  /** The step's deps with a seat that writes what the visit says and answers like a real seat. */
  const prompts: string[] = [];
  const depsWith = (edit: () => void): DirectStepDeps => {
    const d = directDeps(true, repoRoot, ctx());
    return {
      ...d,
      review: undefined,
      exec: (cmd, o) => gitExec(cmd, { ...(o ?? {}) }) as never,
      ensureTree: (o) =>
        ensureSpecifyWorktreeWithProvision(
          (cmd, po) => gitExec(cmd, { ...(po ?? {}) }) as never,
          o,
        ) as never,
      dispatch: (async (spec) => {
        prompts.push(spec.prompt);
        edit();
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
  };

  const exec = ((cmd: string, o?: Record<string, unknown>) =>
    gitExec(cmd, { ...(o ?? {}) })) as never;
  const ref = `refs/pi-rukas/lean-keep/lean-${String(REISSUE)}`;
  // A finished visit creates the tree; then the tree is put in the state a killed visit leaves.
  await withStubForge(ghDir, () =>
    directOutcome(
      ctx(),
      depsWith(() => put(wt, FRESH_SRC_REL, EDITED)),
    ),
  );
  assert(spawnGit(repoRoot, "for-each-ref", ref) === "", "a finished visit leaves no saved work");
  spawnGit(wt, "reset", "--hard", base);
  put(wt, FRESH_SRC_REL, EDITED);
  await openVisit(exec, wt, REISSUE, base);
  if (held === "in a commit") spawnGit(wt, "commit", "-q", "-am", "its own commit");
  if (held === "only on the ref") {
    await saveWork(exec, wt, REISSUE, base);
    spawnGit(wt, "reset", "--hard", base);
    put(wt, "coverage.xml", "<x/>\n");
  }
  // The continued visit's child is cut inside a stash as well: the work still ships.
  prompts.length = 0;
  const second = await withStubForge(ghDir, () =>
    directOutcome(
      ctx(),
      depsWith(() => {
        spawnGit(wt, "stash", "-u");
        throw new Error("cut");
      }),
    ),
  );
  assert(
    prompts.length === 1 && prompts[0]?.includes(DIRECT_FINISHER_LEAD) === true,
    `a continued visit goes straight to the finisher (${String(prompts.length)} dispatched)`,
  );
  assert(
    second.kind === "delivered" &&
      spawnGit(wt, "show", `HEAD:${FRESH_SRC_REL}`) === EDITED.trimEnd() &&
      spawnGit(repoRoot, "rev-parse", `lean/issue-${String(REISSUE)}`) === second.directHead,
    `work held ${held} survives the re-entry and ships (${second.kind})`,
  );
  assert(!spawnGit(wt, "ls-files").includes("coverage.xml"), "and the stray file does not");
  // The next run on the same base starts fresh, also over a tree somebody left dirty.
  put(wt, "stray.log", "x\n");
  const third = await withStubForge(ghDir, () =>
    directOutcome(
      ctx(),
      depsWith(() => {}),
    ),
  );
  assert(third.kind === "fell-through", `a finished visit is not continued (${third.kind})`);
  spawnGit(repoRoot, "worktree", "remove", "--force", wt);
  repository.dispose();
}

// The share: for every time left, the first child ends no later than one child alone would, and inside the line.
{
  const MIN = 60_000;
  const now = 1_700_000_000_000;
  for (const left of [5, 10, 14, 16, 20, 60, 180])
    for (const full of [30 * MIN, Number.POSITIVE_INFINITY]) {
      const at = (share: number) => {
        const ctx = {
          run: { deadlineMs: now + left * MIN },
          now: () => now,
        } as unknown as HandlerCtx;
        return leanStepBound(
          { deadlineMs: sharedDeadline(ctx, share).run.deadlineMs, now },
          full,
          "direct",
        ).boundMs;
      };
      assert(
        at(0.6) <= at(1) && (left < 60 || full !== Number.POSITIVE_INFINITY || at(0.6) < at(1)),
        `${String(left)} min left, row ${String(full / MIN)}: shared ${String(at(0.6) / MIN)} min, alone ${String(at(1) / MIN)} min`,
      );
    }
}

console.log(failures() === 0 ? "✓ test-lean-direct-interrupted" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
