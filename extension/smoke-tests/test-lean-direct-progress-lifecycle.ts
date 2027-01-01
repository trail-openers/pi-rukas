#!/usr/bin/env bun
/** Lifecycle guarantees for durable direct-step progress. */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDirectProgress } from "../src/lean/direct-progress.ts";
import { runLean } from "../src/lean/engine.ts";
import { emptyRunningState } from "../src/progress.ts";
import { createRun, leanStateFile, saveRun } from "../src/lean/state.ts";

let exit = 0;
function check(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const seed = {
  version: "test",
  baseSha: "0".repeat(40),
  branch: "feature/issue-1",
};

{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-progress-owner-"));
  try {
    const result = await runLean({
      repoRoot: dir,
      issue: 1,
      seed,
      now: () => 1,
      handlers: {
        ready: async () => ({ kind: "ok" }),
        direct: async () => ({ kind: "fell-through", reason: "test" }),
      },
    });
    const record = JSON.parse(readFileSync(leanStateFile(dir, 1), "utf8")) as {
      owner?: { alive?: boolean };
    };
    check(result.state === "handed-back", "the owner fixture reaches a terminal run");
    check(
      record.owner === undefined || record.owner.alive === false,
      "a terminal run does not claim its released owner is still alive",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-progress-cut-"));
  const controller = new AbortController();
  let handlerFinished = false;
  try {
    const running = runLean({
      repoRoot: dir,
      issue: 1,
      seed,
      now: () => 1,
      signal: controller.signal,
      stepKillGraceMs: 20,
      handlers: {
        ready: async () => ({ kind: "ok" }),
        direct: async (ctx) => {
          ctx.registerProgressClose?.(() => undefined, { drainHandler: true });
          await new Promise<void>((resolve) => {
            ctx.signal?.addEventListener(
              "abort",
              () => {
                setTimeout(() => {
                  handlerFinished = true;
                  resolve();
                }, 40);
              },
              { once: true },
            );
          });
          return { kind: "fell-through", reason: "cut" };
        },
      },
    });
    await Bun.sleep(5);
    controller.abort();
    const result = await running;
    check(result.state === "handed-back", "the cooperative cut settles");
    check(handlerFinished, "the terminal record waits for a cooperative handler to unwind");
  } finally {
    controller.abort();
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-progress-cut-unbounded-"));
  const controller = new AbortController();
  let lateCtx: import("../src/lean/engine.ts").HandlerCtx | undefined;
  try {
    const running = runLean({
      repoRoot: dir,
      issue: 1,
      seed,
      now: () => 1,
      signal: controller.signal,
      stepKillGraceMs: 20,
      handlers: {
        ready: async () => ({ kind: "ok" }),
        direct: async (ctx) => {
          lateCtx = ctx;
          ctx.registerProgressClose?.(() => new Promise<void>(() => undefined), {
            drainHandler: true,
          });
          await new Promise<never>(() => undefined);
          return { kind: "fell-through", reason: "cut" };
        },
      },
    });
    await Bun.sleep(5);
    controller.abort();
    const result = await Promise.race([running, Bun.sleep(250).then(() => undefined)]);
    check(result?.state === "handed-back", "a wedged handler cannot hold the cut open");
    if (lateCtx !== undefined) {
      const before = readFileSync(leanStateFile(dir, 1), "utf8");
      lateCtx.noteProgress?.({ noChildSince: 999 });
      const after = readFileSync(leanStateFile(dir, 1), "utf8");
      check(after === before, "late progress cannot overwrite the terminal record");
    }
  } finally {
    controller.abort();
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-progress-close-error-"));
  try {
    const result = await runLean({
      repoRoot: dir,
      issue: 1,
      seed,
      now: () => 1,
      handlers: {
        ready: async () => ({ kind: "ok" }),
        direct: async (ctx) => {
          ctx.registerProgressClose?.(() => Promise.reject(new Error("cleanup failed")));
          return { kind: "fell-through", reason: "test" };
        },
      },
    });
    check(result.state === "handed-back", "a cleanup failure becomes a step error, not a thrown run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-progress-resume-"));
  try {
    const run = createRun({
      issue: 1,
      version: "test",
      models: {},
      baseSha: "0".repeat(40),
      branch: "feature/issue-1",
    });
    run.state = "direct";
    run.counters = { buildAttempts: 1, reviewDone: false, draft: false };
    run.steps = [
      { key: "1:ready:0", state: "ready", startedAt: 1, outcome: { kind: "ok" } },
      {
        key: "1:direct:0",
        state: "direct",
        startedAt: 2,
        progress: {
          child: {
            role: "developer",
            startedAt: 2,
            lastActivityAt: 3,
            attempt: 1,
            alive: true,
          },
        },
      },
    ];
    saveRun(dir, run);
    let observed: Record<string, unknown> | undefined;
    const result = await runLean({
      repoRoot: dir,
      issue: 1,
      now: () => 4,
      handlers: {
        direct: async (ctx) => {
          const progress = createDirectProgress(ctx);
          const child = progress.start({ role: "developer" });
          child.progress(emptyRunningState("developer"));
          const record = JSON.parse(readFileSync(leanStateFile(dir, 1), "utf8")) as {
            steps?: Array<{ key?: string; progress?: Record<string, unknown> }>;
          };
          observed = record.steps?.find((step) => step.key === "1:direct:0")?.progress;
          return { kind: "fell-through", reason: "resume test" };
        },
      },
    });
    const child = observed?.child as { attempt?: number; alive?: boolean } | undefined;
    check(result.state === "handed-back", "the resumed direct step settles");
    check(child?.attempt === 2 && child.alive === true, "the resumed dispatch is live");
    check(observed?.liveChild === undefined, "settlement does not resurrect the prior dead child");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

process.exit(exit);
