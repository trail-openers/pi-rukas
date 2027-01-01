#!/usr/bin/env bun
/** Regression rows for the #3069 deletion-guard and driver-attribution repairs. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { resetGateTree } from "../src/lean-direct-tree.ts";
import { restoreWork } from "../src/lean/keep-work.ts";
import { resetWorktreeToBase } from "../src/lean/specify-reset.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import { registerDeletionGuard } from "../src/write-fence-deletion.ts";
import { fakePi, toolCall } from "./lib/write-fence-deletion-harness.ts";

const base = mkdtempSync(path.join(os.tmpdir(), "review-3069-regressions-"));
try {
  const repo = path.join(base, "repo");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]): void => {
    execFileSync("git", args, { cwd, stdio: "ignore" });
  };
  const gitOut = (cwd: string, ...args: string[]): string =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "test");
  git(repo, "config", "user.email", "test@example.com");
  writeFileSync(path.join(repo, "tracked"), "x");
  git(repo, "add", "tracked");
  git(repo, "commit", "-q", "-m", "base");
  const head = gitOut(repo, "rev-parse", "HEAD");
  const own = path.join(repo, ".worktrees", "own");
  const other = path.join(repo, ".worktrees", "other");
  for (const tree of [own, other]) git(repo, "worktree", "add", "-q", "--detach", tree, "HEAD");
  writeFileSync(path.join(other, "fs"), "do not delete");
  mkdirSync(path.join(own, "nested"), { recursive: true });

  const pi = fakePi();
  registerDeletionGuard(pi, {
    env: {
      PI_ENSEMBLE_ROLE: "developer",
      PI_ENSEMBLE_WRITE_ROOT: own,
      PI_ENSEMBLE_WRITE_REPO: repo,
    },
    cwd: path.join(own, "nested"),
  });
  const envResult = await toolCall(pi, `env -C ${other} rm -rf ../other`);
  assert.equal(envResult?.block, true, "env -C must not redirect a relative deletion");
  symlinkSync(other, path.join(own, "other-link"), "dir");
  const symlinkEnvResult = await toolCall(pi, `env -C ../other-link rm -rf ../other`);
  assert.equal(symlinkEnvResult?.block, true, "env -C must resolve its directory before `..`");
  const interpreterCommand = `cd ${other} && node -e 'require("fs").rmSync("fs"); console.log(${JSON.stringify(path.join(own, "keep"))})'`;
  const interpreterResult = await toolCall(pi, interpreterCommand);
  assert.equal(
    interpreterResult?.block,
    true,
    "an unrelated literal must not hide a foreign interpreter deletion",
  );

  const exec: VerifyExec = async (command, opts) => ({
    stdout: execFileSync(command, opts?.argv ?? [], { cwd: opts?.cwd, encoding: "utf8" }),
  });
  writeFileSync(path.join(own, "untracked"), "delete me");
  await resetGateTree(exec, own, head);
  await resetWorktreeToBase(exec, other, head, "", undefined, true);
  const tree = gitOut(own, "rev-parse", "HEAD^{tree}");
  const saved = gitOut(own, "commit-tree", tree, "-p", head, "-m", "saved");
  git(own, "update-ref", "refs/pi-rukas/lean-keep/lean-7", saved);
  writeFileSync(path.join(own, "untracked-after-restore"), "delete me too");
  await restoreWork(exec, own, 7, head, "restore-branch");
  assert.equal(existsSync(path.join(own, "untracked-after-restore")), false);
  assert.equal(existsSync(path.join(other, "fs")), false);

  const log = path.join(repo, ".pi", "work-state", "worktree-deletions.jsonl");
  const records = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  for (const [command, target] of [
    ["lean-direct-tree.ts", own],
    ["lean/specify-reset.ts", other],
    ["lean/keep-work.ts", own],
  ] as const) {
    assert.ok(
      records.some(
        (record) =>
          record.role === "driver" && record.command === command && record.target === target,
      ),
      `missing driver attribution for ${command}`,
    );
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}
