#!/usr/bin/env bun
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { discardsUncommittedWork } from "../src/bash-command-parser.ts";

const root = mkdtempSync(path.join(tmpdir(), "proof-global-clean-"));
const wt = path.join(root, "repo");
mkdirSync(wt);
const git = (...args: string[]): void => {
  execFileSync("git", ["-C", wt, ...args], { stdio: "ignore" });
};
try {
  execFileSync("git", ["init", "-q", "-b", "main", wt], { stdio: "ignore" });
  writeFileSync(path.join(wt, "tracked.txt"), "base\n");
  git("add", "tracked.txt");
  git(
    "-c",
    "user.name=review",
    "-c",
    "user.email=review@example.com",
    "commit",
    "-q",
    "-m",
    "base",
  );
  const keep = path.join(wt, "keep.txt");
  writeFileSync(keep, "uncommitted work\n");

  const command = "git -c core.foo=bar clean -fd";
  const refused = discardsUncommittedWork(command) !== undefined;
  if (!refused)
    execFileSync("git", ["-c", "core.foo=bar", "clean", "-fd"], { cwd: wt, stdio: "ignore" });
  assert.equal(
    existsSync(keep),
    true,
    "a global-option clean deleted the unrelated untracked file",
  );
  assert.equal(refused, true, "the guard allowed a clean behind a global git option");
} finally {
  rmSync(root, { recursive: true, force: true });
}
