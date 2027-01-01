#!/usr/bin/env bun
/** Concurrent direct dispatches keep attempt numbers monotonic and retain the live child. */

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
const result = { role: "developer", ok: true, text: "done", toolUses: [], ms: 0, exitCode: 0 };
const first = wrapped({ role: "developer" }, {});
const second = wrapped({ role: "developer" }, {});
controls[0]?.options.onProgress?.({ ...emptyRunningState("developer"), done: false });
controls[1]?.options.onProgress?.({ ...emptyRunningState("developer"), done: false });
const latest = writes.at(-1)?.child as { attempt?: number; alive?: boolean } | undefined;
check(latest?.attempt === 2 && latest?.alive === true, "the newest live dispatch owns the row");
controls[1]?.resolve(result);
await second;
const afterSecond = writes.at(-1) as {
  child?: { attempt?: number; alive?: boolean };
  liveChild?: { attempt?: number; alive?: boolean };
  noChildSince?: number;
} | undefined;
check(afterSecond?.child?.attempt === 2, "the durable attempt never moves backwards");
check(afterSecond?.child?.alive === false, "the ended newest child is not called live");
check(
  afterSecond?.liveChild?.attempt === 1 && afterSecond.liveChild.alive === true,
  "the still-live older child remains visible",
);
check(afterSecond?.noChildSince === undefined, "a live older child clears the childless timestamp");
const olderActivity = afterSecond?.liveChild?.attempt;
controls[0]?.options.onProgress?.({ ...emptyRunningState("developer"), done: false });
const afterOlder = writes.at(-1) as {
  child?: { attempt?: number };
  liveChild?: { attempt?: number; lastActivityAt?: number };
} | undefined;
check(afterOlder?.child?.attempt === 2, "older progress cannot renumber the current row");
check(
  afterOlder?.liveChild?.attempt === olderActivity &&
    typeof afterOlder.liveChild.lastActivityAt === "number",
  "the older child's turn boundary is still persisted",
);
controls[0]?.resolve(result);
await first;
const final = writes.at(-1) as {
  child?: { alive?: boolean };
  liveChild?: unknown;
  noChildSince?: number;
} | undefined;
check(final?.child?.alive === false, "the final child is not live");
check(final?.liveChild === undefined, "the final row has no separate live child");
check(typeof final?.noChildSince === "number", "the final child leaves a childless timestamp");
const childlessAt = final?.noChildSince;
session.close();
check(
  (writes.at(-1) as { noChildSince?: number } | undefined)?.noChildSince === childlessAt,
  "closing the step does not restart the childless clock",
);

{
  const resumedWrites: Array<Record<string, unknown>> = [];
  const resumedCtx = {
    run: { steps: [{ key: "1:direct:0", progress: afterSecond }] },
    stepKey: "1:direct:0",
    now: () => ++clock,
    noteProgress: (fields: Record<string, unknown>) => resumedWrites.push(fields),
  } as unknown as HandlerCtx;
  const resumed = createDirectProgress(resumedCtx);
  resumed.start({ role: "developer" });
  const attempt = (resumedWrites.at(-1)?.child as { attempt?: number } | undefined)?.attempt;
  check(attempt === 3, "a resumed step allocates after the highest persisted concurrent attempt");
  await resumed.close();
}

{
  const prior = {
    role: "developer",
    startedAt: 1,
    lastActivityAt: 2,
    attempt: 1,
    alive: true,
  };
  const resumedWrites: Array<Record<string, unknown>> = [];
  const resumedCtx = {
    run: { steps: [{ key: "1:direct:0", progress: { child: prior } }] },
    stepKey: "1:direct:0",
    now: () => ++clock,
    noteProgress: (fields: Record<string, unknown>) => resumedWrites.push(fields),
  } as unknown as HandlerCtx;
  const resumed = createDirectProgress(resumedCtx);
  const next = resumed.start({ role: "developer" });
  const started = resumedWrites.at(-1) as {
    liveChild?: { attempt?: number };
    noChildSince?: number;
  };
  check(started.liveChild?.attempt === 1, "a new dispatch retains an older live child");
  check(started.noChildSince === undefined, "an older live child clears the childless timestamp");
  next.progress({ ...emptyRunningState("developer"), done: false });
  const progressing = resumedWrites.at(-1) as { liveChild?: { attempt?: number } };
  check(progressing.liveChild?.attempt === 1, "the older live child survives the newer turn boundary");
  await resumed.close();
}

{
  const root = new Error("root dispatch failure");
  let writes = 0;
  const cleanupCtx = {
    run: { steps: [] },
    stepKey: "1:direct:0",
    now: () => ++clock,
    noteProgress: () => {
      writes += 1;
      if (writes === 3) throw new Error("cleanup failed");
    },
  } as unknown as HandlerCtx;
  const session = createDirectProgress(cleanupCtx);
  const wrapped = session.wrap(async (_spec, options) => {
    options.onProgress?.({ ...emptyRunningState("developer"), done: false });
    throw root;
  });
  const caught = await wrapped({ role: "developer" }, {}).then(
    () => undefined,
    (err: unknown) => err,
  );
  check(caught === root, "cleanup cannot replace the dispatch failure");
  await session.close().catch(() => undefined);
}

{
  let writes = 0;
  const cleanupCtx = {
    run: { steps: [] },
    stepKey: "1:direct:0",
    now: () => ++clock,
    noteProgress: () => {
      writes += 1;
      if (writes === 3) throw new Error("cleanup failed");
    },
  } as unknown as HandlerCtx;
  const session = createDirectProgress(cleanupCtx);
  const wrapped = session.wrap(async (_spec, options) => {
    options.onProgress?.({ ...emptyRunningState("developer"), done: false });
    return result;
  });
  const returned = await wrapped({ role: "developer" }, {}).then(
    (value) => value,
    (err: unknown) => err,
  );
  check(returned === result, "cleanup cannot replace a successful dispatch result");
  await session.close().catch(() => undefined);
}

process.exit(exit);
