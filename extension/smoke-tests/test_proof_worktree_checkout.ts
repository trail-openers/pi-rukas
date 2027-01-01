#!/usr/bin/env bun
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { discardsUncommittedWork } from "../src/bash-command-parser.ts";

const root = mkdtempSync(path.join(tmpdir(), "proof-worktree-checkout-"));
const source = path.join(root, "source");
const target = path.join(root, "target");
mkdirSync(source, { recursive: true });
mkdirSync(target, { recursive: true });
const git = (cwd: string, ...args: string[]): void => {
  execFileSync("git", args, { cwd, stdio: "ignore" });
};
const commit = (cwd: string): void => {
  git(cwd, "add", "-A");
  git(
    cwd,
    "-c",
    "user.name=review",
    "-c",
    "user.email=review@example.com",
    "commit",
    "-q",
    "-m",
    "base",
  );
};
try {
  execFileSync("git", ["init", "-q", "-b", "main", source], { stdio: "ignore" });
  execFileSync("git", ["init", "-q", "-b", "main", target], { stdio: "ignore" });
  writeFileSync(path.join(source, "src"), "source committed\n");
  commit(source);
  writeFileSync(path.join(target, "src"), "target base\n");
  commit(target);
  writeFileSync(path.join(source, "src"), "source local\n");
  writeFileSync(path.join(target, "src"), "target uncommitted\n");

  const command = `git -C ${source} --work-tree ${target} checkout HEAD -- src`;
  const refused = discardsUncommittedWork(command) !== undefined;
  if (!refused)
    execFileSync(
      "git",
      ["-C", source, "--work-tree", target, "checkout", "HEAD", "--", "src"],
      { cwd: source, stdio: "ignore" },
    );
  assert.equal(
    readFileSync(path.join(target, "src"), "utf8"),
    "target uncommitted\n",
    "the checkout restored the source repository's bytes over the target's unrelated edit",
  );
  assert.equal(refused, true, "the guard vouched for the wrong work tree");
} finally {
  rmSync(root, { recursive: true, force: true });
}
