#!/usr/bin/env bun
/** Concurrent direct dispatches keep attempt numbers monotonic and retain the live child. */

import assert from "node:assert/strict";
import { createDirectProgress } from "../src/lean/direct-progress.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { emptyRunningState } from "../src/progress.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";

const writes: Array<Record<string, unknown>> = [];
let clock = 1_000;
const ctx = {
  run: { steps: [] },
  stepKey: "1:direct:0",
  now: () => ++clock,
  noteProgress: (fields: Record<string, unknown>) => writes.push(fields),
} as unknown as HandlerCtx;
const session = createDirectProgress(ctx);
const controls: Array<{
  options: Parameters<Parameters<typeof session.wrap>[0]>[1];
  resolve: (result: DispatchResult) => void;
}> = [];
const wrapped = session.wrap(
  (_spec: DispatchSpec, options: Parameters<Parameters<typeof session.wrap>[0]>[1]) =>
    new Promise<DispatchResult>((resolve) => controls.push({ options, resolve })),
);
const result: DispatchResult = { role: "developer", ok: true, text: "done", toolUses: [], ms: 0, exitCode: 0 };
const first = wrapped({ role: "developer", prompt: "one" }, {});
const second = wrapped({ role: "developer", prompt: "two" }, {});
controls[0]?.options.onProgress?.({ ...emptyRunningState("developer"), done: false });
controls[1]?.options.onProgress?.({ ...emptyRunningState("developer"), done: false });
assert.equal((writes.at(-1)?.child as { attempt?: number; alive?: boolean })?.attempt, 2);
assert.equal((writes.at(-1)?.child as { alive?: boolean })?.alive, true);
controls[1]?.resolve(result);
await second;
const afterSecond = writes.at(-1) as {
  child?: { attempt?: number; alive?: boolean };
  liveChild?: { attempt?: number; alive?: boolean };
  noChildSince?: number;
};
assert.equal(afterSecond.child?.attempt, 2);
assert.equal(afterSecond.child?.alive, false);
assert.equal(afterSecond.liveChild?.attempt, 1);
assert.equal(afterSecond.liveChild?.alive, true);
assert.equal(afterSecond.noChildSince, undefined);
controls[0]?.resolve(result);
await first;
const final = writes.at(-1) as { child?: { alive?: boolean }; liveChild?: unknown; noChildSince?: number };
assert.equal(final.child?.alive, false);
assert.equal(final.liveChild, undefined);
assert.equal(typeof final.noChildSince, "number");
await session.close();

{
  const resumedWrites: Array<Record<string, unknown>> = [];
  const resumedCtx = {
    run: { steps: [{ key: "1:direct:0", progress: { child: { role: "developer", startedAt: 1, lastActivityAt: 2, attempt: 4, alive: false } } }] },
    stepKey: "1:direct:0",
    now: () => ++clock,
    noteProgress: (fields: Record<string, unknown>) => resumedWrites.push(fields),
  } as unknown as HandlerCtx;
  const resumed = createDirectProgress(resumedCtx);
  const pending = resumed.wrap(async () => result)({ role: "developer", prompt: "resume" }, {});
  assert.equal((resumedWrites.at(-1)?.child as { attempt?: number })?.attempt, 5);
  await pending;
  await resumed.close();
}

{
  let now = 1_000;
  const finishedWrites: Array<Record<string, unknown>> = [];
  const finishedCtx = {
    run: { steps: [] },
    stepKey: "1:direct:0",
    now: () => now,
    noteProgress: (fields: Record<string, unknown>) => finishedWrites.push(fields),
  } as unknown as HandlerCtx;
  const finishedSession = createDirectProgress(finishedCtx);
  let options: Parameters<Parameters<typeof finishedSession.wrap>[0]>[1] | undefined;
  let resolve!: (value: DispatchResult) => void;
  const pending = finishedSession.wrap(
    (_spec: DispatchSpec, opts: Parameters<Parameters<typeof finishedSession.wrap>[0]>[1]) => {
      options = opts;
      return new Promise<DispatchResult>((done) => {
        resolve = done;
      });
    },
  )({ role: "developer", prompt: "finish" }, {});
  now = 1_100;
  options?.onProgress?.({ ...emptyRunningState("developer"), done: false });
  now = 1_200;
  resolve(result);
  await pending;
  const finished = finishedWrites.at(-1) as {
    child?: { lastActivityAt?: number };
    noChildSince?: number;
  };
  assert.equal(finished.child?.lastActivityAt, 1_200);
  assert.equal(finished.noChildSince, 1_200);
  now = 1_300;
  await finishedSession.close();
  const cleaned = finishedWrites.at(-1) as {
    child?: { lastActivityAt?: number };
    noChildSince?: number;
  };
  assert.equal(cleaned.child?.lastActivityAt, 1_200, "cleanup preserves the finish timestamp");
  assert.equal(cleaned.noChildSince, 1_200);
}

{
  const priorWrites: Array<Record<string, unknown>> = [];
  const priorCtx = {
    run: {
      steps: [
        {
          key: "1:direct:0",
          progress: {
            child: { role: "developer", startedAt: 1, lastActivityAt: 2, attempt: 1, alive: false },
            dispatches: [{}, {}, {}, {}],
          },
        },
      ],
    },
    stepKey: "1:direct:0",
    now: () => ++clock,
    noteProgress: (fields: Record<string, unknown>) => priorWrites.push(fields),
  } as unknown as HandlerCtx;
  const priorSession = createDirectProgress(priorCtx);
  const pending = priorSession.wrap(async () => result)({ role: "developer", prompt: "prior" }, {});
  assert.equal(
    (priorWrites.at(-1)?.child as { attempt?: number })?.attempt,
    5,
    "a resumed step continues after its recorded dispatch rows",
  );
  await pending;
  await priorSession.close();
}

{
  const cleanupWrites: Array<Record<string, unknown>> = [];
  const cleanupCtx = {
    run: { steps: [] },
    stepKey: "1:direct:0",
    now: () => ++clock,
    noteProgress: (fields: Record<string, unknown>) => cleanupWrites.push(fields),
  } as unknown as HandlerCtx;
  const cleanupSession = createDirectProgress(cleanupCtx);
  let options: Parameters<Parameters<typeof cleanupSession.wrap>[0]>[1] | undefined;
  const pending = cleanupSession.wrap(
    (_spec: DispatchSpec, opts: Parameters<Parameters<typeof cleanupSession.wrap>[0]>[1]) => {
      options = opts;
      const child = {
        pid: process.pid,
        exitCode: null,
        signalCode: null,
        once: () => child,
        off: () => {
          throw new Error("listener cleanup failed");
        },
      };
      opts.onStdin?.({} as never, child as never);
      return Promise.resolve(result);
    },
  )({ role: "developer", prompt: "cleanup" }, {});
  await pending;
  assert.equal(result.role, "developer");
  await cleanupSession.close();
}

{
  const failingCtx = {
    run: { steps: [] },
    stepKey: "1:direct:0",
    now: () => ++clock,
    noteProgress: () => {
      throw new Error("progress store failed");
    },
  } as unknown as HandlerCtx;
  const failingSession = createDirectProgress(failingCtx);
  const pending = failingSession.wrap(async () => result)({ role: "developer", prompt: "store" }, {});
  await pending;
  assert.equal(result.role, "developer");
  await failingSession.close();
}

{
  const abortCtx = {
    run: { steps: [] },
    stepKey: "1:direct:0",
    now: () => ++clock,
    noteProgress: () => undefined,
  } as unknown as HandlerCtx;
  const abortSession = createDirectProgress(abortCtx);
  const controller = new AbortController();
  controller.abort();
  let killed = false;
  const pending = abortSession.wrap(
    (_spec: DispatchSpec, opts: Parameters<Parameters<typeof abortSession.wrap>[0]>[1]) => {
      const child = {
        pid: process.pid,
        exitCode: null,
        signalCode: null,
        once: () => child,
        off: () => child,
        kill: () => {
          killed = true;
          return true;
        },
      };
      opts.onStdin?.({} as never, child as never);
      return Promise.resolve(result);
    },
  )({ role: "developer", prompt: "aborted" }, { signal: controller.signal });
  await pending;
  await abortSession.close();
  assert.equal(killed, true, "a late spawn after abort is still terminated");
}

console.log("PASS test-lean-direct-progress-concurrency");
