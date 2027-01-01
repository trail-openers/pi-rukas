#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { directOutcome } from "../src/lean-direct-handler.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import { directRepairVisit } from "../src/lean-direct-repair.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { createRun, type Step } from "../src/lean/state.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { git } from "./lib/lean-review-fixtures.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { fakeGhDir, withStubForge } from "./lib/lean-seed-fixtures.ts";
import { ON_SPEC_BODY } from "./lib/lean-direct-on-arm.ts";

const repoRoot = mkdtempSync(path.join(tmpdir(), "proof-repair-base-"));
try {
  git(repoRoot, "init", "-q", "-b", "main");
  put(repoRoot, "src.ts", "export const value = 1;\n");
  git(repoRoot, "add", "-A");
  git(repoRoot, "commit", "-q", "-m", "base");
  const baseSha = git(repoRoot, "rev-parse", "HEAD");
  const wt = path.join(repoRoot, ".worktrees", "lean-7");
  git(repoRoot, "worktree", "add", "-q", "-B", "lean/issue-7", wt, baseSha);
  put(wt, "src.ts", "export const value = 2;\n");
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "delivered");
  const delivered = git(wt, "rev-parse", "HEAD");
  put(wt, "src.ts", "export const value = 3;\n");
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "moved");

  const direct: Step = {
    key: "7:direct:0",
    state: "direct",
    startedAt: 1,
    outcome: { kind: "delivered", directHead: delivered },
  };
  const review: Step = {
    key: "7:review:0",
    state: "review",
    startedAt: 2,
    outcome: {
      kind: "done",
      proofBlocking: [
        {
          severity: "HIGH",
          claim: "finding",
          check: "proof/check.sh",
          command: "sh proof/check.sh",
          checkText: "echo AssertionError: finding",
        },
      ],
    },
  };
  const current: Step = { key: "7:direct:1", state: "direct", startedAt: 3 };
  const run = createRun({
    issue: 7,
    version: "test",
    models: {},
    baseSha,
    branch: "lean/issue-7",
  });
  run.state = "direct";
  run.counters.buildAttempts = 2;
  run.steps = [direct, review, current];
  const ctx: HandlerCtx = {
    repoRoot,
    issue: 7,
    run,
    steps: run.steps,
    stepKey: current.key,
    now: () => 1,
  };
  const config = { buildRow: {}, verify: { fast: "echo base-red; exit 1", full: "true" } };
  const deps: DirectStepDeps = {
    exec: gitExec,
    ensureTree: async () => {
      throw new Error("repair must not provision");
    },
    configure: async () => config,
    arm: () => ({ opts: {}, fired: () => undefined }),
    buildAttempts: 2,
    maxBuildAttempts: 4,
    verifyDeps: {
      exec: gitExec,
      loadConfig: async () => config,
      fetchIssueBody: async () => ON_SPEC_BODY,
    },
    dispatch: async () => {
      throw new Error("the repair child must not run");
    },
  };
  assert(directRepairVisit(ctx.steps, ctx.stepKey) !== undefined);
  await assert.rejects(
    withStubForge(fakeGhDir(ON_SPEC_BODY), () => directOutcome(ctx, deps)),
    /refusing to reset the worktree/,
    "a red base must not hide the repair step's moved-branch refusal",
  );
} finally {
  rmSync(repoRoot, { recursive: true, force: true });
}
