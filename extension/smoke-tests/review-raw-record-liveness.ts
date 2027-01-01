#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadRun, saveRun } from "../src/lean/state-store.ts";
import { createRun, leanStateFile, type LeanRun } from "../src/lean/state.ts";
import { selfIdentity } from "../src/process-liveness.ts";
import { renderLeanStatus } from "../src/work-status.ts";

const dir = mkdtempSync(path.join(tmpdir(), "review-raw-liveness-"));
try {
  const identity = selfIdentity();
  const dead = {
    host: identity.host,
    pidns: identity.pidns,
    pid: 4_294_967_200,
    startTime: "1",
  };
  const run = {
    ...createRun({
      issue: 1,
      version: "test",
      models: {},
      baseSha: "0".repeat(40),
      branch: "feature/issue-1",
    }),
    state: "direct",
    owner: { ...dead, alive: true },
    steps: [
      {
        key: "1:direct:0",
        state: "direct",
        startedAt: 1_000,
        progress: {
          child: {
            role: "developer",
            startedAt: 1_000,
            lastActivityAt: 2_000,
            attempt: 1,
            alive: true,
            ...dead,
          },
        },
      },
    ],
  } as unknown as LeanRun;
  saveRun(dir, run);
  let loaded: LeanRun | undefined;
  try {
    loaded = loadRun(dir, 1);
  } catch {
    // The base loader does not know the new progress fields; the renderer still
    // gives this check an assertion there instead of a setup error.
  }
  if (loaded !== undefined) {
    assert.equal(loaded.owner?.alive, false);
    assert.equal(loaded.steps[0]?.progress?.child?.alive, false);
  }
  renderLeanStatus(loaded ?? run, dir);
  const raw = JSON.parse(readFileSync(leanStateFile(dir, 1), "utf8")) as {
    owner?: { alive?: boolean };
    steps?: Array<{ progress?: { child?: { alive?: boolean } } }>;
  };
  assert.ok(raw.owner, "the durable record must keep naming its owner");
  assert.notEqual(
    raw.owner.alive,
    true,
    "the durable owner row must not stay alive after a read proves it dead",
  );
  const rawChild = raw.steps[0]?.progress?.child;
  assert.ok(rawChild, "the durable record must keep its child row");
  assert.notEqual(
    rawChild.alive,
    true,
    "the durable child row must not stay live after a read proves it dead",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
