#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  openVisit,
  restoreWork,
  saveInterrupted,
  saveWork,
} from "../src/lean/keep-work.ts";
import type { ExecFn } from "../src/worktree.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";
import { originRepo } from "./lib/lean-seed-fixtures.ts";

const exec = ((cmd: string, opts?: Parameters<ExecFn>[1]) => gitExec(cmd, opts ?? {})) as ExecFn;
const repo = originRepo({
  withOrigin: false,
  workJson: false,
  files: { "src/a.ts": "export const a = 1;\n" },
});
const root = repo.repoRoot;
const issue = 3126;
try {
  const base = spawnGit(root, "rev-parse", "HEAD");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src/a.ts"), "export const a = 2;\n");
  await openVisit(exec, root, issue, base);
  await saveWork(exec, root, issue, base);
  spawnGit(root, "reset", "--hard", base);
  spawnGit(root, "clean", "-fdq");

  await saveInterrupted(exec, root, issue, base);
  await restoreWork(exec, root, issue, base, "lean/review-3126");

  assert.equal(
    spawnGit(root, "show", ":src/a.ts"),
    "export const a = 2;",
    "interrupted recovery must not replace the saved source with a base-state tree",
  );
} finally {
  repo.dispose();
}
