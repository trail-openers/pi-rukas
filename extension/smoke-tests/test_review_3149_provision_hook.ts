#!/usr/bin/env bun
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { copyScratchCell } from "../src/lean-direct-attempts-copy.ts";
import * as tree from "../src/lean-direct-proof-review-tree.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";

const sandbox = mkdtempSync(path.join(tmpdir(), "review-3149-hook-"));
const repo = path.join(sandbox, "repo");
const dir = path.join(sandbox, "scratch");
try {
  mkdirSync(path.join(repo, ".pi"), { recursive: true });
  spawnGit(repo, "init", "-q");
  writeFileSync(path.join(repo, "tracked.txt"), "base\n");
  writeFileSync(
    path.join(repo, ".pi/worktree-setup"),
    `#!/bin/sh
set -eu
common=$(git rev-parse --path-format=absolute --git-common-dir)
if [ "$common" = "$PWD/.git" ]; then
  echo "provisioning hook requires its worktree common dir" >&2
  exit 1
fi
printf 'provisioned\\n' > provisioned.marker
`,
    { mode: 0o755 },
  );
  spawnGit(repo, "add", ".");
  spawnGit(repo, "commit", "-qm", "base");
  const base = spawnGit(repo, "rev-parse", "HEAD");
  const open = tree.openScratchClone ?? tree.openScratch;
  const ready = await open({ exec: gitExec }, repo, dir, base, repo);
  assert.equal(ready, true, "the scratch tree should be created");
  assert.equal(
    existsSync(path.join(dir, "provisioned.marker")),
    true,
    "the existing worktree provisioning hook must still complete in the reusable tree",
  );
  const first = path.join(sandbox, "first");
  const second = path.join(sandbox, "second");
  await copyScratchCell(dir, first);
  await copyScratchCell(dir, second);
  assert.equal(lstatSync(path.join(first, ".git")).isDirectory(), true);
  assert.equal(lstatSync(path.join(second, ".git")).isDirectory(), true);
  writeFileSync(path.join(first, "tracked.txt"), "first\n");
  writeFileSync(path.join(first, ".git", "first-only"), "first\n");
  assert.equal(readFileSync(path.join(second, "tracked.txt"), "utf8"), "base\n");
  assert.equal(existsSync(path.join(second, ".git", "first-only")), false);
  assert.equal(existsSync(path.join(`${dir}.main`, ".git", "first-only")), false);
} finally {
  tree.closeScratch(dir);
  rmSync(sandbox, { recursive: true, force: true });
}
console.log("provisioning hook completed");
