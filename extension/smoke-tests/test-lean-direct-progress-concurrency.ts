#!/usr/bin/env bun
/** Concurrent direct dispatches cannot move the durable attempt backwards or resurrect a dead child. */

import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { createDirectProgress } from "../src/lean/direct-progress.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { emptyRunningState } from "../src/progress.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";

let exit = 0;
function check(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

type Control = {
  options: Parameters<ReturnType<typeof createDirectProgress>["wrap"]>[1];
  resolve: (result: DispatchResult) => void;
};
const controls: Control[] = [];
const writes: Array<Record<string, unknown>> = [];
let clock = 1_000;
const ctx = {
  run: { steps: [] },
  stepKey: "1:direct:0",
  now: () => ++clock,
  noteProgress: (fields: Record<string, unknown>) => writes.push(fields),
} as unknown as HandlerCtx;
const session = createDirectProgress(ctx);
const dispatch = (spec: DispatchSpec, options: Control["options"]) =>
  new Promise<DispatchResult>((resolve) => controls.push({ options, resolve }));
const wrapped = session.wrap(dispatch);
const result = { role: "developer", ok: true, text: "done", toolUses: [] } as DispatchResult;
const first = wrapped({ role: "developer" }, {});
const second = wrapped({ role: "developer" }, {});
controls[0]?.options.onProgress?.({ ...emptyRunningState("developer"), done: false });
controls[1]?.options.onProgress?.({ ...emptyRunningState("developer"), done: false });
check(writes.at(-1)?.child !== undefined, "a child record is written while dispatches are open");
const latest = writes.at(-1)?.child as { attempt?: number; alive?: boolean } | undefined;
check(latest?.attempt === 2 && latest?.alive === true, "the newest dispatch owns the live row");
controls[1]?.resolve(result);
await second;
const afterSecond = writes.at(-1)?.child as
  | { attempt?: number; alive?: boolean; lastActivityAt?: number }
  | undefined;
check(afterSecond?.attempt === 1, "the live older dispatch owns the row when the newest ends");
check(afterSecond?.alive === true, "the ended newest child does not hide the live older child");
const olderActivity = afterSecond?.lastActivityAt;
controls[0]?.options.onProgress?.({ ...emptyRunningState("developer"), done: false });
const afterOlderProgress = writes.at(-1)?.child as
  | { attempt?: number; alive?: boolean; lastActivityAt?: number }
  | undefined;
check(
  afterOlderProgress?.attempt === 1 && afterOlderProgress.alive === true,
  "an older turn remains visible after the newest child ends",
);
check(
  typeof olderActivity === "number" &&
    typeof afterOlderProgress?.lastActivityAt === "number" &&
    afterOlderProgress.lastActivityAt > olderActivity,
  "the older child's new turn boundary is persisted",
);
controls[0]?.resolve(result);
await first;
const afterFirst = writes.at(-1) as { child?: { alive?: boolean }; noChildSince?: number };
check(afterFirst.child?.alive === false, "the final child is not live");
check(typeof afterFirst.noChildSince === "number", "the final child leaves a childless timestamp");
await session.close();

{
  const spawnWrites: Array<Record<string, unknown>> = [];
  const spawnCtx = {
    run: { steps: [] },
    stepKey: "1:direct:0",
    now: () => ++clock,
    noteProgress: (fields: Record<string, unknown>) => spawnWrites.push(fields),
  } as unknown as HandlerCtx;
  const spawnSession = createDirectProgress(spawnCtx);
  const child = spawnSession.start({ role: "developer" });
  const processHandle = Object.assign(new EventEmitter(), {
    pid: undefined,
    exitCode: null,
    signalCode: null,
  }) as ChildProcess;
  child.spawn(processHandle);
  const spawned = spawnWrites.at(-1)?.child as { alive?: boolean } | undefined;
  check(spawned?.alive === true, "the spawn handle marks the child live");
  child.finish();
  const ended = spawnWrites.at(-1)?.child as { alive?: boolean } | undefined;
  check(ended?.alive === false, "the spawn handle's end marks the child not live");
  await spawnSession.close();
}

{
  const closeWrites: Array<Record<string, unknown>> = [];
  const closeCtx = {
    run: { steps: [] },
    stepKey: "1:direct:0",
    now: () => ++clock,
    noteProgress: (fields: Record<string, unknown>) => closeWrites.push(fields),
  } as unknown as HandlerCtx;
  const closeSession = createDirectProgress(closeCtx);
  const first = closeSession.start({ role: "developer" });
  first.progress({ ...emptyRunningState("developer"), done: false });
  closeSession.start({ role: "code-review-specialist" });
  await closeSession.close();
  const final = closeWrites.at(-1) as
    | { child?: { alive?: boolean }; noChildSince?: number }
    | undefined;
  check(final?.child?.alive === false, "closing concurrent dispatches leaves no live child");
  check(
    typeof final?.noChildSince === "number",
    "closing concurrent dispatches records how long the step has had no child",
  );
}

process.exit(exit);
