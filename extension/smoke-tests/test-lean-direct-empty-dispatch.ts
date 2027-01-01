#!/usr/bin/env bun
/** A pre-spawn rejection remains a durable lean dispatch and a hand-back cause. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mock } from "bun:test";
import { execp } from "../src/exec.ts";
import { runDirectAttempt } from "../src/lean-direct-step.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import { parsePiSpec, renderPiSpec } from "../src/lean/spec.ts";

const childProcess = await import("node:child_process");
mock.module("node:child_process", () => ({
  ...childProcess,
  spawn: () => {
    throw new Error("spawn ENOENT");
  },
}));
process.env.PI_ENSEMBLE_FORBID_LIVE_SPAWN = "1";
process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";
const { spawnSpecialist } = await import("../src/spawn.ts");

const repo = mkdtempSync(path.join(tmpdir(), "empty-dispatch-proof-"));
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
git("init", "-q");
git("config", "user.email", "proof@example.invalid");
git("config", "user.name", "proof");
writeFileSync(path.join(repo, "a.txt"), "a\n");
git("add", "a.txt");
git("commit", "-q", "-m", "base");
const head = git("rev-parse", "HEAD");
const parsed = parsePiSpec(renderPiSpec({ problem: "proof", size: "S", criteria: [] }));
assert(parsed.ok, "the proof spec must parse");
const deps = {
  exec: execp,
  ensureTree: async () => ({ wt: repo, linked: [] }),
  configure: async () => ({ verify: {} }),
  arm: () => ({ opts: {}, fired: () => undefined }),
  dispatch: () => spawnSpecialist({ role: "developer", prompt: "offline" }, {}),
  buildAttempts: 0,
  maxBuildAttempts: 1,
};
const verdict = await runDirectAttempt(
  {
    repoRoot: repo,
    issue: 1,
    exec: execp,
    now: () => 1700000000000,
    run: { branch: "feature/proof", baseSha: head, deadlineMs: undefined, notConfigured: true },
  },
  deps as never,
  repo,
  head,
  parsed.spec,
);
assert(
  verdict.dispatches?.some((row) => row.cause === "no-child-started") === true,
  "a rejected pre-spawn lean child must be recorded with its no-child-started cause",
);
const handback = neededFromLog([
  {
    key: "1:direct:0",
    state: "direct",
    startedAt: 0,
    outcome: {
      kind: "fell-through",
      reason: verdict.reason ?? "the child failed",
      dispatches: verdict.dispatches ?? [],
    },
  },
] as never);
assert(
  handback.includes("no child started"),
  "the lean hand-off must name the rejected child's no-child-started cause",
);
process.exit(0);
