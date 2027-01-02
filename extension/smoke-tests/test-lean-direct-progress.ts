#!/usr/bin/env bun
/** A direct step publishes its current child while the step is still open. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { type LeanRun, leanStateFile } from "../src/lean/state.ts";
import { emptyRunningState, formatElapsed } from "../src/progress.ts";
import { renderLeanStatus } from "../src/work-status.ts";
import { childReply } from "./lib/lean-direct-child-turn.ts";
import { ON_ISSUE, ON_NOW, runDirectCase } from "./lib/lean-direct-on-arm.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const firstStarted = deferred();
const secondStarted = deferred();
const releaseFirst = deferred();
const releaseSecond = deferred();
let clock = ON_NOW;
let dispatches = 0;
let repoRoot = "";

const running = runDirectCase({
  turns: [{}],
  now: () => {
    clock += 1_000;
    return clock;
  },
  dispatch: async (spec, options) => {
    repoRoot = path.resolve(spec.cwd ?? ".", "..", "..");
    dispatches++;
    options.onProgress?.({ ...emptyRunningState(spec.role), done: false });
    if (dispatches === 1) {
      firstStarted.resolve();
      await releaseFirst.promise;
    } else {
      secondStarted.resolve();
      await releaseSecond.promise;
    }
    return childReply({});
  },
});

function openDirectStep(): Record<string, unknown> | undefined {
  if (repoRoot === "") return undefined;
  const record = JSON.parse(readFileSync(leanStateFile(repoRoot, ON_ISSUE), "utf8")) as {
    steps?: Array<Record<string, unknown>>;
  };
  return record.steps?.find(
    (step) => step.state === "direct" && step.outcome === undefined,
  ) as Record<string, unknown> | undefined;
}

try {
  await Promise.race([
    firstStarted.promise,
    Bun.sleep(5_000).then(() => {
      throw new Error("the first direct child did not start");
    }),
  ]);
  const first = openDirectStep()?.progress as Record<string, unknown> | undefined;
  const firstChild = first?.child as Record<string, unknown> | undefined;
  assert.equal(firstChild?.role, "developer");
  assert.equal(firstChild?.attempt, 1);
  assert.equal(typeof firstChild?.startedAt, "number");
  assert.equal(typeof firstChild?.lastActivityAt, "number");
  assert.equal(firstChild?.alive, true);
  assert.equal(first?.noChildSince, undefined);

  releaseFirst.resolve();
  await Promise.race([
    secondStarted.promise,
    Bun.sleep(5_000).then(() => {
      throw new Error("the second direct child did not start");
    }),
  ]);
  const second = openDirectStep()?.progress as Record<string, unknown> | undefined;
  const secondChild = second?.child as Record<string, unknown> | undefined;
  assert.equal(secondChild?.role, "developer");
  assert.equal(secondChild?.attempt, 2);
  assert.equal(typeof secondChild?.startedAt, "number");
  assert.ok(clock >= (secondChild?.startedAt ?? Number.POSITIVE_INFINITY));
  assert.notEqual(secondChild?.lastActivityAt, firstChild?.lastActivityAt);
  assert.equal(secondChild?.alive, true);
  const statusNow = clock + 5_000;
  const status = renderLeanStatus(
    JSON.parse(readFileSync(leanStateFile(repoRoot, ON_ISSUE), "utf8")) as LeanRun,
    repoRoot,
    statusNow,
  );
  assert.ok(status.includes(`attempt ${String(secondChild?.attempt)}`), status);
  assert.ok(
    status.includes(`age ${formatElapsed(statusNow - (secondChild?.startedAt ?? statusNow))}`),
    status,
  );

  const owner = JSON.parse(readFileSync(leanStateFile(repoRoot, ON_ISSUE), "utf8")) as {
    owner?: { pid?: number; alive?: boolean };
  };
  assert.equal(owner.owner?.pid, process.pid);
  assert.equal(owner.owner?.alive, true);
} finally {
  releaseFirst.resolve();
  releaseSecond.resolve();
  const result = await running;
  result.repository.dispose();
}

console.log("PASS test-lean-direct-progress");
