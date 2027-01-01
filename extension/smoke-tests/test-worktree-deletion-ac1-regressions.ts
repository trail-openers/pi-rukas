#!/usr/bin/env bun
/** AC1 regressions: git basename removal, find -delete, and substitution scope. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { registerDeletionGuard } from "../src/write-fence-deletion.ts";
import { fakePi, toolCall } from "./lib/write-fence-deletion-harness.ts";

const base = mkdtempSync(path.join(os.tmpdir(), "deletion-ac1-regressions-"));
try {
  const repo = path.join(base, "repo");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "test");
  git(repo, "config", "user.email", "test@example.com");
  writeFileSync(path.join(repo, "tracked"), "x");
  git(repo, "add", "tracked");
  git(repo, "commit", "-q", "-m", "base");
  const own = path.join(repo, ".worktrees", "own");
  const other = path.join(repo, ".worktrees", "other");
  for (const tree of [own, other]) git(repo, "worktree", "add", "-q", "--detach", tree, "HEAD");

  const runIfAllowed = (command: string, env: NodeJS.ProcessEnv, cwd: string): void => {
    try {
      execFileSync("bash", ["-c", command], {
        cwd,
        env: { ...process.env, ...env },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      assert.fail(`the fixture command did not run: ${String(err)}`);
    }
  };

  // An ordinary directory with the same basename must not mask the registered tree.
  mkdirSync(path.join(repo, "other"));
  const opsEnv = { PI_ENSEMBLE_ROLE: "ops", HOME: base, TMPDIR: base };
  const ops = fakePi();
  registerDeletionGuard(ops, {
    env: opsEnv,
    cwd: repo,
    roots: { cwd: repo, labels: [repo], allowed: [repo], repoRoot: repo },
  });
  const basenameCommand = `git -C ${repo} worktree remove --force other`;
  const basenameResult = await toolCall(ops, basenameCommand);
  if (basenameResult?.block !== true) runIfAllowed(basenameCommand, opsEnv, repo);
  assert.equal(
    existsSync(other),
    true,
    "the guard allowed git to remove another lane's registered worktree by basename",
  );

  // A stale marker is not a registered direct worktree and must not hide the
  // registered tree git selects by the same basename.
  writeFileSync(
    path.join(repo, "other", ".git"),
    `gitdir: ${repo}/.git/worktrees/stale\n`,
  );
  const staleBasenameResult = await toolCall(ops, basenameCommand);
  if (staleBasenameResult?.block !== true) runIfAllowed(basenameCommand, opsEnv, repo);
  assert.equal(
    existsSync(other),
    true,
    "a stale .git marker masked the registered worktree during basename removal",
  );

  rmSync(path.join(repo, "other", ".git"));
  mkdirSync(path.join(repo, "other", ".git"));
  writeFileSync(path.join(repo, "other", ".git", "HEAD"), "ref: refs/heads/main\n");
  const staleDirectoryResult = await toolCall(ops, basenameCommand);
  if (staleDirectoryResult?.block !== true) runIfAllowed(basenameCommand, opsEnv, repo);
  assert.equal(
    existsSync(other),
    true,
    "a stale .git directory masked the registered worktree during basename removal",
  );

  const absoluteRmCommand = `node -e 'require("child_process").execFileSync("/bin/rm", ["-rf", ${JSON.stringify(other)}])'`;
  const absoluteRmResult = await toolCall(ops, absoluteRmCommand);
  if (absoluteRmResult?.block !== true) runIfAllowed(absoluteRmCommand, opsEnv, repo);
  assert.equal(
    existsSync(other),
    true,
    "an absolute rm executable escaped the interpreter deletion reader",
  );

  const developerEnv = {
    PI_ENSEMBLE_ROLE: "developer",
    PI_ENSEMBLE_WRITE_ROOT: own,
    PI_ENSEMBLE_WRITE_REPO: repo,
    HOME: base,
    TMPDIR: base,
  };
  const developer = fakePi();
  registerDeletionGuard(developer, { env: developerEnv, cwd: own });
  const findCommand = `find ${other} -delete -exec echo '{}' \\;`;
  const findResult = await toolCall(developer, findCommand);
  if (findResult?.block !== true) runIfAllowed(findCommand, developerEnv, own);
  assert.equal(
    existsSync(other),
    true,
    "the guard allowed find -delete to remove another lane's worktree",
  );

  const optimizedFindCommand = `find -O2 ${other} -delete`;
  const optimizedFindResult = await toolCall(developer, optimizedFindCommand);
  if (optimizedFindResult?.block !== true)
    runIfAllowed(optimizedFindCommand, developerEnv, own);
  assert.equal(
    existsSync(other),
    true,
    "a find global option hid the foreign start path",
  );

  const foreignFile = path.join(other, "foreign-untracked");
  writeFileSync(foreignFile, "must survive");

  const unshareCommand = `unshare -w ${other} rm -rf foreign-untracked`;
  const unshareResult = await toolCall(developer, unshareCommand);
  if (unshareResult?.block !== true) runIfAllowed(unshareCommand, developerEnv, own);
  assert.equal(
    existsSync(foreignFile),
    true,
    "unshare --wd deleted a file in a foreign registered worktree",
  );

  const spacedFile = path.join(other, "foo bar");
  writeFileSync(spacedFile, "must survive");
  const spacedCommand = `cd ${other} && node -e 'require("fs").rmSync("foo bar"); console.log(${JSON.stringify(path.join(own, "keep"))})'`;
  const spacedResult = await toolCall(developer, spacedCommand);
  if (spacedResult?.block !== true) runIfAllowed(spacedCommand, developerEnv, own);
  assert.equal(
    existsSync(spacedFile),
    true,
    "a quoted relative interpreter target with a space deleted a foreign worktree file",
  );

  const substitutionEnv = { ...developerEnv, GIT_WORK_TREE: own, TARGET: other };
  const substitution = fakePi();
  registerDeletionGuard(substitution, { env: substitutionEnv, cwd: own });
  const pythonCommand = `python3 -c 'import os; base=os.getenv("TARGET"); os.remove(f"{base}/foreign-untracked")'`;
  const pythonResult = await toolCall(substitution, pythonCommand);
  if (pythonResult?.block !== true) runIfAllowed(pythonCommand, substitutionEnv, own);
  assert.equal(
    existsSync(foreignFile),
    true,
    "a Python f-string hid an environment-built foreign target",
  );
  for (const command of [
    `GIT_WORK_TREE=$TARGET; echo "$(git clean -fdx)"; GIT_WORK_TREE=${own}`,
    `GIT_WORK_TREE=${other}; echo "$(git clean -fdx)"; GIT_WORK_TREE=${own}`,
  ]) {
    const result = await toolCall(substitution, command);
    if (result?.block !== true) runIfAllowed(command, substitutionEnv, own);
    assert.equal(
      existsSync(foreignFile),
      true,
      "the guard allowed a foreign git clean hidden by a later assignment",
    );
  }

  const ownResult = await toolCall(developer, `git -C ${repo} worktree remove --force own`);
  assert.equal(ownResult, undefined, "the owning lane may remove its own tree by basename");
} finally {
  rmSync(base, { recursive: true, force: true });
}
