#!/usr/bin/env bun
/** The direct gate must not turn an unjudged base probe into an excuse. */
import { mock } from "bun:test";
import assert from "node:assert";
import { execp } from "../src/exec.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import type { ProjectRosterOutcome } from "../src/lean/verify-roster.ts";
import { VerifyInfraError } from "../src/lean/verify-types.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

const realRoster = await import("../src/lean/verify-roster.ts");
let rosterOutcome: ProjectRosterOutcome = { status: "none", reason: "unset" };
mock.module(new URL("../src/lean/verify-roster.ts", import.meta.url).href, () => ({
  ...realRoster,
  buildProjectRoster: async () => rosterOutcome,
}));
const { directVerifyOutcome } = await import("../src/lean-direct-verify.ts");

const ISSUE = 2666;
const branch = `lean/issue-${ISSUE}`;
const RED_TIER = `sh -c 'echo "Cannot find module x" 1>&2; exit 1'`;

function fixture(hook?: string) {
  const repo = tempGitRepo(`direct-baseline-${ISSUE}`);
  const baseSha = worktreeCommit(repo.dir, {
    "README": "x\n",
    ...(hook === undefined ? {} : { ".pi/worktree-setup": hook }),
  });
  const wt = specifyWorktreePath(repo.dir, ISSUE);
  return { ...repo, baseSha, wt, branch };
}

async function gate(repo: ReturnType<typeof fixture>) {
  rosterOutcome = {
    status: "roster",
    record: {
      baseSha: repo.baseSha,
      files: ["tests/a.py"],
      passed: ["tests/a.py::passes"],
      failed: [],
      baseFailed: [],
      total: 1,
      baseTotal: 1,
    },
  };
  return await directVerifyOutcome(
    {
      repoRoot: repo.dir,
      issue: ISSUE,
      run: { branch, baseSha: repo.baseSha, deadlineMs: undefined },
      now: Date.now,
      reserveMs: 0,
    },
    {
      exec: ((cmd: string, opts: Record<string, unknown> = {}) => execp(cmd, opts)) as never,
      timeoutMs: 5_000,
      loadConfig: async () =>
        ({
          version: 1,
          autoMerge: false,
          budgets: {},
          verify: { fast: RED_TIER, test: "sh {file}" },
        }) as never,
      fetchIssueBody: async () => renderPiSpec(defaultSpec()),
    },
  );
}

{
  const repo = fixture();
  try {
    await execp("git", {
      argv: ["worktree", "add", "-q", "-b", branch, repo.wt, repo.baseSha],
      cwd: repo.dir,
    });
    const result = await gate(repo);
    assert.equal(result.verdict, "unknown");
    assert.match(result.reason, /dependenc|base probe/i);
  } finally {
    repo.cleanup();
  }
}

{
  const repo = fixture("#!/bin/sh\nexit 7\n");
  try {
    await execp("git", {
      argv: ["worktree", "add", "-q", "-b", branch, repo.wt, repo.baseSha],
      cwd: repo.dir,
    });
    let thrown: unknown;
    try {
      await gate(repo);
    } catch (err) {
      thrown = err;
    }
    assert(
      thrown instanceof VerifyInfraError && thrown.message.includes(".pi/worktree-setup failed (exit 7)"),
      `a failed hook is infrastructure, not an unknown excuse (${String(thrown)})`,
    );
  } finally {
    repo.cleanup();
  }
}

console.log("✓ test-lean-direct-baseline-probe");
