#!/usr/bin/env bun
/** The direct gate must not turn an unjudged base probe into an excuse. */
import { mock } from "bun:test";
import assert from "node:assert";
import { execp } from "../src/exec.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import type { ProjectRosterOutcome } from "../src/lean/verify-roster.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { spawnGit } from "./lib/lean-direct-git.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";

const realRoster = await import("../src/lean/verify-roster.ts");
let rosterOutcome: ProjectRosterOutcome = { status: "none", reason: "unset" };
mock.module(new URL("../src/lean/verify-roster.ts", import.meta.url).href, () => ({
  ...realRoster,
  buildProjectRoster: async () => rosterOutcome,
}));
const { directVerifyOutcome } = await import("../src/lean-direct-verify.ts");

const ISSUE = 2666;
const branch = `lean/issue-${ISSUE}`;
const RED_TIER = `echo "FAIL: head red"; exit 1`;
const GREEN_ROSTER: ProjectRosterOutcome = {
  status: "roster",
  record: {
    baseSha: "0".repeat(40),
    files: ["tests/a.py"],
    passed: ["tests/a.py::passes"],
    failed: [],
    baseFailed: [],
    total: 1,
    baseTotal: 1,
  },
};

function fixture(hook: string, files: Record<string, string> = {}) {
  const repo = tempGitRepo(`direct-baseline-${ISSUE}`);
  const baseSha = worktreeCommit(repo.dir, {
    ".gitignore": ".worktrees/\n",
    ".pi/worktree-setup": hook,
    ...files,
  });
  const wt = specifyWorktreePath(repo.dir, ISSUE);
  spawnGit(repo.dir, "worktree", "add", "-q", "-b", branch, wt, baseSha);
  worktreeCommit(wt, { "feature.ts": "export const feature = true;\n" });
  return { ...repo, baseSha };
}

function executor(advance?: (opts: Record<string, unknown>) => void) {
  const gitEnv = {
    ...gitTestEnv(),
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };
  return ((cmd: string, opts: Record<string, unknown> = {}) => {
    if (cmd === "git") {
      advance?.(opts);
      return execp(cmd, {
        ...opts,
        env: { ...gitEnv, ...((opts.env as Record<string, string> | undefined) ?? {}) },
      }) as never;
    }
    return execp(cmd, opts) as never;
  }) as never;
}

async function gate(
  repo: ReturnType<typeof fixture>,
  now: () => number,
  deadlineMs: number,
  exec = executor(),
) {
  rosterOutcome = GREEN_ROSTER;
  return await directVerifyOutcome(
    {
      repoRoot: repo.dir,
      issue: ISSUE,
      run: { branch, baseSha: repo.baseSha, deadlineMs },
      now,
      reserveMs: 0,
    },
    {
      exec,
      timeoutMs: 5_000,
      loadConfig: async () =>
        ({ version: 1, autoMerge: false, budgets: {}, verify: { fast: RED_TIER } }) as never,
      fetchIssueBody: async () => renderPiSpec(defaultSpec()),
    },
  );
}

const env = {
  PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "1",
  PI_ENSEMBLE_LEAN_BASELINE_BASE_SETUP: undefined,
  PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: undefined,
};

// A tracked dependency removed by the hook leaves the base unjudged. The head red
// must remain a refusal, not become a pre-existing failure and a green gate.
{
  const repo = fixture("#!/bin/sh\nrm -rf node_modules\n", {
    "node_modules/dep/index.js": "export const dep = 1;\n",
  });
  try {
    const result = await withEnv(env, () => gate(repo, () => 0, 3_600_000));
    assert.equal(result.verdict, "unknown");
    assert.match(result.reason, /verify\.fast/);
    assert.match(result.reason, /dependenc/);
  } finally {
    repo.cleanup();
  }
}

// The probe's checkout consumes 800 ms of a 1000 ms gate. Its sleeping hook gets
// the 199 ms left outside the handoff allowance, not the stale 999 ms tier bound.
{
  const repo = fixture("#!/bin/sh\nsleep 0.5\n");
  let now = 0;
  const exec = executor((opts) => {
    const argv = opts.argv as string[] | undefined;
    if (
      argv?.includes("worktree") &&
      argv.includes("add") &&
      argv.some((arg) => arg.includes("baseline"))
    )
      now = 800;
  });
  try {
    const result = await withEnv(env, () => gate(repo, () => now, 1_000, exec));
    assert.equal(result.verdict, "unknown");
    assert.match(result.reason, /\.pi\/worktree-setup exceeded its 199 ms/);
  } finally {
    repo.cleanup();
  }
}

console.log("✓ test-lean-direct-baseline-probe");
