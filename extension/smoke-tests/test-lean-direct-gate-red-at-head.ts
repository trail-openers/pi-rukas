#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-direct-gate-red-at-head — a tier red on both head runs, whose base probe the wall
 * cuts, is a red at the head: the gate says so, and never a pass.
 *
 * Restored from the S2 row of `test-lean-direct-gate-share.ts`, which judged the proof-fix round that
 * read this reading; that round is gone, so the row now asks the gate's own answer. The tier really
 * runs (it is red by its own output), its first run and the confirming rerun are real, and the wall
 * passes the clock while the rerun is in flight, so the leg that names "red at head on two runs" is the
 * one that answers. The roster is scripted to `none`, so it never runs the tier.
 */
import { mock } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import type { ProjectRosterOutcome } from "../src/lean/verify-roster.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

const realRoster = await import("../src/lean/verify-roster.ts");
let rosterOutcome: ProjectRosterOutcome = { status: "none", reason: "unset" };
mock.module(new URL("../src/lean/verify-roster.ts", import.meta.url).href, () => ({
  ...realRoster,
  buildProjectRoster: async () => rosterOutcome,
}));
const { directVerifyOutcome } = await import("../src/lean-direct-verify.ts");

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const ISSUE = 2760;
const branch = `lean/issue-${String(ISSUE)}`;
const DEADLINE = 3_600_000;
const scratch = mkdtempSync(path.join(tmpdir(), "gate-red-at-head-"));
/** Red on every run: the suite is red at the head and at the base. */
const redTier = `echo "AssertionError: the suite is red"; exit 1`;

const { dir, cleanup } = tempGitRepo("gate-red-at-head");
const gitEnv = gitTestEnv();
const g = (args: string[]): string =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: gitEnv }).trim();
const base = worktreeCommit(dir, {
  README: "red\n",
  ".gitignore": ".worktrees/\n",
  ".pi/work.json": JSON.stringify({ version: 1, verify: { fast: "true" } }),
});
g(["worktree", "add", "-q", "-b", branch, specifyWorktreePath(dir, ISSUE), base]);
const wt = specifyWorktreePath(dir, ISSUE);
execFileSync("sh", ["-c", `echo "export const add = (a, b) => a - b;" > ${wt}/feature.ts`]);
execFileSync("git", ["-C", wt, "add", "-A"], { env: gitEnv });
execFileSync(
  "git",
  ["-C", wt, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "fold"],
  { env: gitEnv },
);

// The tier's calls: the toolchain canary (1), the first run (2), the confirming rerun (3). The wall passes
// the deadline on the rerun, so the leg that reads the base probe's clock names the red at head.
let now = 1;
let tierCalls = 0;
const exec = ((c: string, o: Record<string, unknown> = {}) => {
  if (c === redTier) {
    tierCalls += 1;
    if (tierCalls === 3) now = DEADLINE + 1;
  }
  return execp(c, {
    ...o,
    ...(c === "git"
      ? {
          env: {
            ...gitEnv,
            GIT_AUTHOR_NAME: "t",
            GIT_AUTHOR_EMAIL: "t@t",
            GIT_COMMITTER_NAME: "t",
            GIT_COMMITTER_EMAIL: "t@t",
          },
        }
      : {}),
  }) as never;
}) as never;

const v = await directVerifyOutcome(
  {
    repoRoot: dir,
    issue: ISSUE,
    run: { branch, baseSha: base, deadlineMs: DEADLINE },
    now: () => now,
    reserveMs: 0,
  },
  {
    exec,
    timeoutMs: 5_000,
    loadConfig: async () =>
      ({ version: 1, autoMerge: false, budgets: {}, verify: { fast: redTier } }) as never,
    fetchIssueBody: async () => renderPiSpec(defaultSpec()),
  },
);

console.log(`  verdict=${v.verdict} tierCalls=${tierCalls} reason=${v.reason.slice(0, 300)}`);
assert(
  v.verdict !== "pass" && v.verdict !== "green",
  `a tier red on both head runs is not a pass (${v.verdict})`,
);
assert(
  v.reason.includes("red at head on two runs"),
  "the wall names the red at head, on the two runs it saw",
);

rmSync(scratch, { recursive: true, force: true });
cleanup();
if (exit !== 0) process.exit(1);
console.log("✓ test-lean-direct-gate-red-at-head");
