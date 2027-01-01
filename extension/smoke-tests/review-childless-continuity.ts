#!/usr/bin/env bun
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { emptyRunningState } from "../src/progress.ts";
import { leanStateFile } from "../src/lean/state.ts";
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
let secondProgress: Record<string, unknown> | undefined;

const running = runDirectCase({
  turns: [{}],
  now: () => {
    clock += 1_000;
    return clock;
  },
  dispatch: async (spec, options) => {
    repoRoot = path.resolve(spec.cwd ?? ".", "..", "..");
    dispatches++;
    if (dispatches === 1) {
      options.onProgress?.({ ...emptyRunningState(spec.role), done: false });
      firstStarted.resolve();
      await releaseFirst.promise;
    } else {
      const raw = JSON.parse(readFileSync(leanStateFile(repoRoot, ON_ISSUE), "utf8")) as {
        steps?: Array<{ state?: string; outcome?: unknown; progress?: Record<string, unknown> }>;
      };
      secondProgress = raw.steps?.find(
        (step) => step.state === "direct" && step.outcome === undefined,
      )?.progress;
      secondStarted.resolve();
      await releaseSecond.promise;
      options.onProgress?.({ ...emptyRunningState(spec.role), done: false });
    }
    return childReply({});
  },
});

try {
  const first = await Promise.race([
    firstStarted.promise.then(() => "started"),
    Bun.sleep(5_000).then(() => "timeout"),
  ]);
  assert.equal(first, "started", "the stub developer was dispatched");
  releaseFirst.resolve();
  const second = await Promise.race([
    secondStarted.promise.then(() => "started"),
    Bun.sleep(5_000).then(() => "timeout"),
  ]);
  assert.equal(second, "started", "the second stub developer was dispatched");
  const child = secondProgress?.child as { startedAt?: number } | undefined;
  const noChildSince = secondProgress?.noChildSince as number | undefined;
  assert.equal(typeof child?.startedAt, "number", "the second child has a start time");
  assert.equal(typeof noChildSince, "number", "the childless interval is recorded");
  assert.ok(
    noChildSince < (child.startedAt ?? Number.POSITIVE_INFINITY),
    "starting a later dispatch must not reset the continuous childless interval",
  );
} finally {
  releaseFirst.resolve();
  releaseSecond.resolve();
  const result = await running;
  result.repository.dispose();
}
