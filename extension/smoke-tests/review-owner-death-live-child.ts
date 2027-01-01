#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { selfIdentity } from "../src/process-liveness.ts";
import {
  assertRunFile,
  createRun,
  leanStateFile,
  loadRun,
  saveRun,
  type LeanRun,
} from "../src/lean/state.ts";

const dir = mkdtempSync(path.join(tmpdir(), "review-owner-death-live-child-"));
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
  owner: {
    host: identity.host,
    pidns: identity.pidns,
    pid: 4_294_967_200,
    startTime: "1",
    alive: true,
  },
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
          pid: process.pid,
          host: identity.host,
          pidns: identity.pidns,
          startTime: identity.startTime,
        },
      },
    },
  ],
} as unknown as LeanRun;

const file = leanStateFile(dir, 1);
let baseLoader = false;
try {
  assertRunFile(run, file);
} catch {
  baseLoader = true;
}

try {
  saveRun(dir, run);
  if (!baseLoader) {
    let loadError: unknown;
    try {
      loadRun(dir, 1);
    } catch (err) {
      loadError = err;
    }
    assert.equal(loadError, undefined, "the current loader accepts the progress record");
  }
  const raw = JSON.parse(readFileSync(file, "utf8")) as LeanRun;
  assert.equal(
    raw.steps[0]?.progress?.child?.alive,
    true,
    "a dead run owner must not rewrite a separately live child as dead",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
