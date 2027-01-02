#!/usr/bin/env bun
/** Each edited base-version run must re-read the gate's room and remaining time. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runEditedBaseVersions } from "../src/lean/verify-roster-edited.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";

const root = mkdtempSync(path.join(tmpdir(), "lean-edited-base-room-"));
const repo = path.join(root, "repo");
mkdirSync(path.join(repo, "tests"), { recursive: true });
spawnGit(repo, "init", "-q", "-b", "main");
spawnGit(repo, "config", "user.email", "lean@example.invalid");
spawnGit(repo, "config", "user.name", "Lean test");
for (const name of ["a", "b"]) {
  writeFileSync(path.join(repo, "tests", `${name}.sh`), `#!/bin/sh\nexit 0\n`);
}
spawnGit(repo, "add", "-A");
spawnGit(repo, "commit", "-q", "-m", "base");
const baseSha = spawnGit(repo, "rev-parse", "HEAD");
for (const name of ["a", "b"]) {
  writeFileSync(path.join(repo, "tests", `${name}.sh`), `#!/bin/sh\necho head-${name}\nexit 0\n`);
}
spawnGit(repo, "add", "-A");
spawnGit(repo, "commit", "-q", "-m", "head");

let runs = 0;
let onRun = () => {};
let onShow = () => {};
const exec: typeof gitExec = async (cmd, opts) => {
  if (cmd === "sh") {
    runs++;
    onRun();
  }
  if (cmd === "git" && opts?.argv?.includes("show")) onShow();
  return gitExec(cmd, opts);
};
const run = (remainingMs: () => number, baseLegsSkipped: () => boolean) =>
  runEditedBaseVersions({
    exec,
    repoRoot: repo,
    wt: repo,
    baseSha,
    template: "sh {file}",
    timeoutMs: 1_000,
    remainingMs,
    baseLegsSkipped,
    baseSkipReason: "review room gone",
    edited: ["tests/a.sh", "tests/b.sh"],
  });

try {
  let skip = false;
  let remaining = 1_000;
  onRun = () => {
    skip = true;
    remaining = 0;
  };
  const room = await run(() => remaining, () => skip);
  assert.equal(room.ok, false);
  if (!room.ok) assert.equal(room.reason, "review room gone");
  assert.equal(runs, 1, "the second base version must not start after review room is gone");

  runs = 0;
  skip = false;
  remaining = 1_000;
  onRun = () => {
    remaining = 0;
  };
  const time = await run(() => remaining, () => skip);
  assert.equal(time.ok, false);
  if (!time.ok) assert.match(time.reason, /no time left/);
  assert.equal(runs, 1, "the second base version must not start after the gate clock is spent");

  runs = 0;
  skip = false;
  remaining = 1_000;
  onRun = () => {};
  onShow = () => {
    skip = true;
    remaining = 0;
  };
  const afterRead = await run(() => remaining, () => skip);
  assert.equal(afterRead.ok, false);
  if (!afterRead.ok) assert.equal(afterRead.reason, "review room gone");
  assert.equal(runs, 0, "a slow base-byte read must not leave a stale timeout for the test");
  console.log("✓ edited base versions re-check review room and remaining time");
} finally {
  rmSync(root, { recursive: true, force: true });
}
