#!/usr/bin/env bun
/** A cut direct handler is drained before the terminal record and lock release. */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runLean } from "../src/lean/engine.ts";

let exit = 0;
function check(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const dir = mkdtempSync(path.join(tmpdir(), "lean-direct-cut-drain-"));
const controller = new AbortController();
let handlerFinished = false;
let registered = false;
try {
  const running = runLean({
    repoRoot: dir,
    issue: 1,
    seed: { version: "test", baseSha: "0".repeat(40), branch: "feature/issue-1" },
    now: () => 1,
    signal: controller.signal,
    stepKillGraceMs: 20,
    handlers: {
      ready: async () => ({ kind: "ok" }),
      direct: async (ctx) => {
        registered = ctx.registerProgressClose !== undefined;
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
  check(result.state === "handed-back", "the cut run settles");
  check(registered, "the direct handler registered its progress cleanup");
  check(handlerFinished, "the terminal record waits for the direct handler to unwind");
} finally {
  controller.abort();
  rmSync(dir, { recursive: true, force: true });
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-direct-cut-unbounded-"));
  const controller = new AbortController();
  let registered = false;
  try {
    const running = runLean({
      repoRoot: dir,
      issue: 1,
      seed: { version: "test", baseSha: "0".repeat(40), branch: "feature/issue-1" },
      now: () => 1,
      signal: controller.signal,
      stepKillGraceMs: 20,
      handlers: {
        ready: async () => ({ kind: "ok" }),
        direct: async (ctx) => {
          registered = ctx.registerProgressClose !== undefined;
          ctx.registerProgressClose?.(() => undefined, { drainHandler: true });
          await new Promise<never>(() => undefined);
          return { kind: "fell-through", reason: "cut" };
        },
      },
    });
    await Bun.sleep(5);
    controller.abort();
    const result = await Promise.race([running, Bun.sleep(250).then(() => undefined)]);
    check(result?.state === "handed-back", "a non-cooperative handler cannot hold the cut open");
    check(registered, "the non-cooperative handler registered its progress cleanup");
  } finally {
    controller.abort();
    rmSync(dir, { recursive: true, force: true });
  }
}

process.exit(exit);
