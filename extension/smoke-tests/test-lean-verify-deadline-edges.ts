#!/usr/bin/env bun
/** The other project-command legs use the same per-spawn bound and named outcome. */
import assert from "node:assert/strict";
import path from "node:path";
import { commandLeg } from "../src/lean-direct-command.ts";
import { directVerifyOutcome } from "../src/lean-direct-verify.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { probeTierAtBase } from "../src/lean/verify-baseline.ts";
import { runProjectSuite } from "../src/lean/verify-roster-command.ts";
import { tierRunStream } from "../src/lean/verify-tier-rerun.ts";
import { runTier } from "../src/lean/verify-steps.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import {
  isVerifyDeadlineBoundError,
  verifyDeadlineExec,
} from "../src/verify-deadline-bound.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { withEnv } from "./lib/env-scope.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

const START = 1_700_000_000_000;
const ENV = {
  PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "599900",
  PI_ENSEMBLE_DISPATCH_CAPS: "1",
  PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND: "1",
};
const named = (err: unknown): boolean => isVerifyDeadlineBoundError(err);

// A tier and its stream rerun each re-read the clock; the second bound is strictly smaller.
{
  let now = START;
  const calls: number[] = [];
  const exec = ((_cmd: string, opts: Record<string, unknown> = {}) => {
    calls.push(Number(opts.timeout));
    return Promise.resolve({ stdout: "" });
  }) as VerifyExec;
  const bound = verifyDeadlineExec({ deadlineMs: START + 600_000, now: () => now }, exec);
  await withEnv({ ...ENV, PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "480000" }, async () => {
    await runTier("fast", "true", "/tmp", bound.exec, 2_000_000);
    now += 1_000;
    await tierRunStream(bound.exec, "true", "/tmp", 2_000_000);
  });
  assert.equal(calls[0], 120_000);
  assert.equal(calls.length, 2, JSON.stringify(calls));
  assert.equal(calls[1], 119_000);
}

// The roster's argv spawn is bounded too; its report reader never turns the kill into a verdict.
{
  const { dir, cleanup } = tempGitRepo("deadline-roster-command");
  try {
    await withEnv(ENV, async () => {
      const calls: number[] = [];
      const exec = ((cmd: string, opts: Record<string, unknown> = {}) => {
        if (cmd !== "git") calls.push(Number(opts.timeout));
        return gitExec(cmd, opts);
      }) as VerifyExec;
      const bound = verifyDeadlineExec({ deadlineMs: START + 600_000, now: () => START }, exec);
      let error: unknown;
      try {
        await runProjectSuite(bound.exec, {
          cwd: dir,
          bin: "sh",
          args: ["-c", "sleep 20"],
          report: path.join(dir, "report.xml"),
          reportCwd: dir,
          timeoutMs: 2_000_000,
        });
        bound.throwIfBounded();
      } catch (err) {
        error = err;
      }
      assert.equal(named(error), true);
      assert.deepEqual(calls, [100]);
    });
  } finally {
    cleanup();
  }
}

// A base-tier probe is bounded and its cleanup git reads still run after the pending error.
{
  const { dir, cleanup } = tempGitRepo("deadline-base-probe");
  try {
    const base = worktreeCommit(dir, { "tests/a_test.ts": "exit 0\n" });
    await withEnv(ENV, async () => {
      const calls: number[] = [];
      const exec = ((cmd: string, opts: Record<string, unknown> = {}) => {
        if (cmd !== "git") calls.push(Number(opts.timeout));
        return gitExec(cmd, opts);
      }) as VerifyExec;
      const bound = verifyDeadlineExec({ deadlineMs: START + 600_000, now: () => START }, exec);
      let error: unknown;
      try {
        await probeTierAtBase({
          repoRoot: dir,
          baseSha: base,
          issue: 2648,
          cmd: "sleep 20",
          timeoutMs: 2_000_000,
          exec: bound.exec,
        });
        bound.throwIfBounded();
      } catch (err) {
        error = err;
      }
      assert.equal(named(error), true);
      assert.deepEqual(calls, [100]);
    });
  } finally {
    cleanup();
  }
}

// Command criteria use the argv per-file runner, not the short git reads around it.
{
  const { dir, cleanup } = tempGitRepo("deadline-command-criteria");
  try {
    const base = worktreeCommit(dir, { "tests/retry_test.ts": "sleep 20\n" });
    await withEnv(ENV, async () => {
      const calls: number[] = [];
      const exec = ((cmd: string, opts: Record<string, unknown> = {}) => {
        if (cmd !== "git") calls.push(Number(opts.timeout));
        return gitExec(cmd, opts);
      }) as VerifyExec;
      const bound = verifyDeadlineExec({ deadlineMs: START + 600_000, now: () => START }, exec);
      let error: unknown;
      try {
        await commandLeg({
          criteria: [{ id: "AC1", text: "held", verify: "command", command: "tests/retry_test.ts" }],
          template: "sh {file}",
          wt: dir,
          baseSha: base,
          exec: bound.exec,
          left: () => 600_000,
          bounded: () => 2_000_000,
        });
        bound.throwIfBounded();
      } catch (err) {
        error = err;
      }
      assert.equal(named(error), true);
      assert.deepEqual(calls, [100]);
    });
  } finally {
    cleanup();
  }
}

// A green roster covers the identical full command: one suite spawn, no second tier spawn.
{
  const { dir, cleanup } = tempGitRepo("deadline-roster-skip");
  try {
    const issue = 2648;
    const branch = `lean/issue-${String(issue)}`;
    const base = worktreeCommit(dir, {
      "tests/a_test.ts": "exit 0\n",
      "run-all.sh": "#!/bin/sh\nprintf '<testsuite><testcase name=\"a\"/></testsuite>' > \"$2\"\n",
    });
    const wt = specifyWorktreePath(dir, issue);
    await gitExec("git", {
      argv: ["worktree", "add", "-q", "-b", branch, wt, base],
      cwd: dir,
    });
    const roster = "bash run-all.sh {dir} {report}";
    await withEnv(
      {
        PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "480000",
        PI_ENSEMBLE_DISPATCH_CAPS: "1",
        PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND: "1",
      },
      async () => {
        const suiteTierRuns: number[] = [];
        const exec = ((cmd: string, opts: Record<string, unknown> = {}) => {
          if (cmd !== "git" && opts.killGroup === true) suiteTierRuns.push(Number(opts.timeout));
          return gitExec(cmd, opts);
        }) as VerifyExec;
        const result = await directVerifyOutcome(
          {
            repoRoot: dir,
            issue,
            run: { branch, baseSha: base, deadlineMs: START + 4_200_000 },
            now: () => START,
            reserveMs: 0,
          },
          {
            exec,
            loadConfig: async () =>
              ({
                version: 1,
                autoMerge: false,
                budgets: {},
                verify: {
                  full: roster,
                  roster,
                  test: "sh {file}",
                  testDir: "tests",
                  testGlob: "*_test.ts",
                },
              }) as never,
            fetchIssueBody: async () => renderPiSpec(defaultSpec()),
          },
        );
        assert.equal(result.verdict, "green");
        assert.equal(result.projectRoster?.baseSkipped, true);
        assert.equal(result.fullSatisfiedBy, "identical");
        assert.equal(suiteTierRuns.length, 1);
      },
    );
  } finally {
    cleanup();
  }
}

console.log("✓ test-lean-verify-deadline-edges");
