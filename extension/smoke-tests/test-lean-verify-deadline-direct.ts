#!/usr/bin/env bun
/** A real direct-gate tier killed by the cycle bound stays named and keeps its work. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { directVerifyOutcome } from "../src/lean-direct-verify.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

const { dir, cleanup } = tempGitRepo("verify-deadline-direct");
try {
  const base = worktreeCommit(dir, { "README.md": "fixture\n" });
  const issue = 2648;
  const branch = `lean/issue-${String(issue)}`;
  const wt = specifyWorktreePath(dir, issue);
  execFileSync("git", ["-C", dir, "worktree", "add", "-q", "-b", branch, wt, base], {
    env: gitTestEnv(),
  });
  const start = Date.now();
  const deadline = start + 600_000;
  const cmd = "sh -c 'echo kept > kept.txt; sleep 20'";
  const calls: unknown[] = [];
  const exec = ((command: string, opts: Record<string, unknown> = {}) => {
    if (command !== "git") calls.push(opts.timeout);
    return gitExec(command, opts);
  }) as VerifyExec;
  let thrown: unknown;
  await withEnv(
    {
      PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "599900",
      PI_ENSEMBLE_DISPATCH_CAPS: "1",
      PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: "0",
      PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND: "1",
    },
    async () => {
      try {
        await directVerifyOutcome(
          {
            repoRoot: dir,
            issue,
            run: { branch, baseSha: base, deadlineMs: deadline },
            now: () => start,
            reserveMs: 0,
          },
          {
            exec,
            timeoutMs: 2_000_000,
            loadConfig: async () =>
              ({ version: 1, autoMerge: false, budgets: {}, verify: { fast: cmd } }) as never,
            fetchIssueBody: async () => renderPiSpec(defaultSpec()),
          },
        );
      } catch (err) {
        thrown = err;
      }
    },
  );
  assert.ok(thrown instanceof Error, `the bound should throw, got ${String(thrown)}`);
  assert.match(thrown.message, /verify deadline bound/);
  assert.match(thrown.message, /timed out/);
  assert.equal(calls[0], 100, "the real tier receives the time left minus the allowance");
  assert.equal(existsSync(path.join(wt, "kept.txt")), true, "the answer cleanup did not erase the work");
  console.log("✓ test-lean-verify-deadline-direct");
} finally {
  cleanup();
}
