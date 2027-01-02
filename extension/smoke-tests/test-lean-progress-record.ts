#!/usr/bin/env bun
/** Read-time owner/child liveness and the durable progress record's shape. */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createRun,
  leanStateFile,
  loadRun,
  saveRun,
  type LeanRun,
} from "../src/lean/state.ts";
import { refreshRunRecord } from "../src/lean/progress-record.ts";
import { progressProblem } from "../src/lean/state-outcome.ts";
import { formatIdentity, selfIdentity } from "../src/process-liveness.ts";
import { renderLeanStatus } from "../src/work-status.ts";
import { withEnv } from "./lib/env-scope.ts";

const BASE_SHA = "0123456789abcdef0123456789abcdef01234567";
const identity = selfIdentity();
const dead = { ...identity, pid: 4_294_967_200, startTime: "1" };

function record(progress: LeanRun["steps"][number]["progress"], owner?: LeanRun["owner"]): LeanRun {
  return {
    ...createRun({
      issue: 1,
      version: "test",
      models: {},
      baseSha: BASE_SHA,
      branch: "lean/issue-1",
    }),
    state: "direct",
    ...(owner === undefined ? {} : { owner }),
    steps: [{ key: "1:direct:0", state: "direct", startedAt: 1_000, progress }],
  };
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-progress-record-"));
  try {
    const run = record(
      {
        child: {
          role: "developer",
          startedAt: 1_000,
          lastActivityAt: 2_000,
          attempt: 2,
          stepAttempt: 0,
          alive: true,
          ...dead,
        },
      },
      { ...dead, alive: true },
    );
    saveRun(dir, run);
    const writeLock = `${leanStateFile(dir, 1)}.write-lock`;
    writeFileSync(writeLock, formatIdentity(dead), "utf8");
    const loaded = loadRun(dir, 1);
    assert.equal(existsSync(writeLock), false, "a dead writer's lock is reclaimed");
    assert.equal(loaded?.owner?.alive, false);
    assert.equal(loaded?.steps[0]?.progress?.child?.alive, false);
    assert.equal(loaded?.steps[0]?.progress?.child?.stepAttempt, 0);
    assert.equal(loaded?.steps[0]?.progress?.noChildSince, 2_000);
    const raw = JSON.parse(readFileSync(leanStateFile(dir, 1), "utf8")) as LeanRun;
    assert.equal(raw.owner?.alive, false, "the read refresh reaches the raw record");
    assert.equal(raw.steps[0]?.progress?.child?.alive, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const refreshed = refreshRunRecord(
    record(
      {
        child: {
          role: "developer",
          startedAt: 1_000,
          lastActivityAt: 2_000,
          attempt: 2,
          alive: false,
          ...dead,
        },
        liveChild: {
          role: "developer",
          startedAt: 1_000,
          lastActivityAt: 3_000,
          attempt: 1,
          alive: true,
          ...dead,
        },
      },
      { ...dead, alive: true },
    ),
  );
  assert.equal(refreshed.steps[0]?.progress?.liveChild, undefined);
  assert.equal(
    refreshed.steps[0]?.progress?.noChildSince,
    3_000,
    "the no-child interval starts when the last live child ended",
  );
}

{
  const refreshed = refreshRunRecord(
    record({
      child: {
        role: "developer",
        startedAt: 1_000,
        lastActivityAt: 2_000,
        attempt: 2,
        alive: false,
        ...dead,
      },
      liveChild: {
        role: "developer",
        startedAt: 1_000,
        lastActivityAt: 3_000,
        attempt: 1,
        alive: true,
        ...dead,
        host: "another-host",
      },
    }),
  );
  assert.equal(
    refreshed.steps[0]?.progress?.noChildSince,
    undefined,
    "an inconclusive older child leaves the no-child interval unknown",
  );
}

{
  const refreshed = refreshRunRecord(
    record(
      {
        child: {
          role: "developer",
          startedAt: 1_000,
          lastActivityAt: 2_000,
          attempt: 1,
          alive: true,
          ...identity,
        },
      },
      { ...dead, alive: true },
    ),
  );
  assert.equal(refreshed.owner?.alive, false);
  assert.equal(
    refreshed.steps[0]?.progress?.child?.alive,
    true,
    "a dead owner does not invalidate a separately proven live child",
  );
}

{
  const refreshed = refreshRunRecord(
    record(
      {
        child: {
          role: "developer",
          startedAt: 1_000,
          lastActivityAt: 2_000,
          attempt: 1,
          alive: true,
        },
      },
      { ...dead, alive: true },
    ),
  );
  assert.equal(refreshed.steps[0]?.progress?.child?.alive, false);
}

{
  const refreshed = refreshRunRecord(
    record({
      child: {
        role: "developer",
        startedAt: 1_000,
        lastActivityAt: 2_000,
        attempt: 1,
        alive: true,
      },
    }, { ...identity, host: "another-host", alive: true }),
  );
  assert.notEqual(
    refreshed.steps[0]?.progress?.child?.alive,
    true,
    "a pid-less child is not proven live by an unknown owner",
  );
}

{
  const refreshed = refreshRunRecord(
    record({
      child: {
        role: "developer",
        startedAt: 1_000,
        lastActivityAt: 2_000,
        attempt: 1,
        alive: true,
        ...dead,
        host: "another-host",
      },
      noChildSince: 1_000,
    }),
  );
  assert.equal(refreshed.steps[0]?.progress?.child?.alive, undefined);
  assert.equal(refreshed.steps[0]?.progress?.noChildSince, undefined);
  const incomplete = refreshRunRecord(
    record({
      child: {
        role: "developer",
        startedAt: 1_000,
        lastActivityAt: 2_000,
        attempt: 1,
        alive: true,
        pid: dead.pid,
      },
    }),
  );
  assert.equal(incomplete.steps[0]?.progress?.child?.alive, undefined);
}

{
  const out = renderLeanStatus(record({ noChildSince: 1_000 }), "/repo", 5_000);
  assert.ok(out.includes("no live child for 4.0s"), out);
  const live = renderLeanStatus(
    record({
      child: {
        role: "developer",
        startedAt: 1_000,
        lastActivityAt: 2_000,
        attempt: 2,
        alive: true,
      },
    }),
    "/repo",
    5_000,
  );
  assert.ok(live.includes("child: developer"), live);
  assert.ok(live.includes("attempt 2"), live);
  assert.ok(live.includes("age 4.0s"), live);
  assert.ok(live.includes("last progress 3.0s ago"), live);
  assert.ok(live.includes("live"), live);
}

await withEnv({ PI_ENSEMBLE_QUIET_STATUS: "1" }, async () => {
  const out = renderLeanStatus(
    record({ noChildSince: 1_000 }, { ...identity, alive: true }),
    "/repo",
    5_000,
  );
  assert.ok(out.includes("owner:"), out);
  assert.ok(out.includes("alive"), out);
  assert.ok(out.includes("no live child for 4.0s"), out);
});

{
  const terminal = refreshRunRecord({
    ...record({
      child: {
        role: "developer",
        startedAt: 1_000,
        lastActivityAt: 2_000,
        attempt: 1,
        alive: true,
      },
    }),
    state: "handed-back",
  });
  assert.equal(terminal.steps[0]?.progress?.child?.alive, false);
  assert.equal(terminal.owner, undefined);
}

assert.notEqual(progressProblem({ child: { role: "developer", startedAt: 1, lastActivityAt: 1, attempt: 0 } }, "direct"), undefined);
assert.equal(progressProblem({ child: { role: "developer", startedAt: 1, lastActivityAt: 1, attempt: 1 } }, "direct"), undefined);
assert.notEqual(progressProblem({ child: { role: "developer", startedAt: 1, lastActivityAt: 1, attempt: 1 } }, "review"), undefined);

console.log("PASS test-lean-progress-record");
