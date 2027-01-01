#!/usr/bin/env bun
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runLean } from "../src/lean/engine.ts";
import { createRun, leanStateFile, saveRun, type LeanRun } from "../src/lean/state.ts";
import { processAlive, selfIdentity, startTimeOfPid } from "../src/process-liveness.ts";

const dir = mkdtempSync(path.join(tmpdir(), "lean-resume-live-child-"));
const child = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(0), 60000)"], {
  stdio: "ignore",
});
assert.ok(child.pid !== undefined);
const identity = selfIdentity();
const run = {
  ...createRun({
    issue: 1,
    version: "test",
    models: {},
    baseSha: "0".repeat(40),
    branch: "feature/issue-1",
  }),
  state: "direct",
  counters: { buildAttempts: 1, reviewDone: false, draft: false },
  owner: { ...identity, alive: true },
  steps: [
    {
      key: "1:ready:0",
      state: "ready",
      startedAt: 1_000,
      endedAt: 2_000,
      outcome: { kind: "ok" },
    },
    {
      key: "1:direct:0",
      state: "direct",
      startedAt: 3_000,
      progress: {
        child: {
          role: "developer",
          startedAt: 3_000,
          lastActivityAt: 4_000,
          attempt: 1,
          alive: true,
          pid: child.pid,
          host: identity.host,
          pidns: identity.pidns,
          startTime: startTimeOfPid(child.pid),
        },
      },
    },
  ],
} as unknown as LeanRun;
try {
  saveRun(dir, run);
  try {
    await runLean({
      repoRoot: dir,
      issue: 1,
      now: () => 5_000,
      handlers: {
        ready: async () => ({ kind: "ok" }),
        direct: async () => ({ kind: "fell-through", reason: "test" }),
      },
    });
  } catch (error) {
    assert.fail(`the resumed run could not be driven: ${String(error)}`);
  }
  const raw = JSON.parse(readFileSync(leanStateFile(dir, 1), "utf8")) as {
    steps: Array<{
      state?: string;
      progress?: { child?: { alive?: boolean }; noChildSince?: number };
      outcome?: { child?: { alive?: boolean }; noChildSince?: number };
    }>;
  };
  const direct = raw.steps.find((step) => step.state === "direct");
  const progress = direct?.outcome ?? direct?.progress;
  assert.ok(progress?.child !== undefined, "the resumed step retains its child record");
  assert.ok(
    progress.child.alive !== false || !processAlive(child.pid),
    "a still-live child must not be recorded as dead merely because the run resumed",
  );
} finally {
  child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
}
