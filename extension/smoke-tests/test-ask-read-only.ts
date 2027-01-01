#!/usr/bin/env bun
import assert from "node:assert/strict";
import { askGitBranchWrite } from "../src/ask-read-only.ts";

for (const command of [
  "git branch proof",
  "git branch 'proof'",
  'git branch "proof"',
  "git branch -d proof",
  "git branch -D proof",
  "git branch -m old new",
  "git branch --set-upstream-to origin/main proof",
  "oo git -C /repo branch proof",
  "oo git --no-pager branch proof",
  "git --no-pager checkout -b proof",
  "git -C /repo switch -c proof",
  "git --git-dir /repo checkout --orphan proof",
  "bash -c 'git branch \"proof\"'",
  "eval 'git branch proof'",
  "env -S 'git branch proof'",
]) {
  assert.equal(askGitBranchWrite(command), true, command);
}

for (const command of [
  "git branch",
  "git branch --show-current",
  "git branch --list",
  "git branch --list proof",
  "git branch --contains HEAD",
  "git --no-pager branch --list proof",
  "git branch --sort -count",
  "git status",
  'echo "git branch proof"',
]) {
  assert.equal(askGitBranchWrite(command), false, command);
}

console.log("ask read-only git branch policy: all groups passed");
