#!/usr/bin/env bun
/** A cut direct step cannot leave a child looking live or accept late progress writes. */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import { leanStateFile } from "../src/lean/state.ts";
import { emptyRunningState } from "../src/progress.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import { ON_ISSUE, ON_NOW, runDirectCase } from "./lib/lean-direct-on-arm.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const started = deferred();
const controller = new AbortController();
let clock = ON_NOW;
let repoRoot = "";
let options: Parameters<DirectStepDeps["dispatch"]>[1] | undefined;
let killed = false;

const running = runDirectCase({
  turns: [{}],
  signal: controller.signal,
  stepKillGraceMs: 20,
  now: () => ++clock,
  dispatch: async (spec, opts) => {
    repoRoot = path.resolve(spec.cwd ?? ".", "..", "..");
    options = opts;
    const child = new EventEmitter() as EventEmitter & {
      pid: number;
      exitCode: null;
      signalCode: null;
      kill: () => boolean;
    };
    child.pid = process.pid;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => {
      killed = true;
      return true;
    };
    opts.onStdin?.({} as never, child as never);
    opts.onProgress?.({ ...emptyRunningState(spec.role), done: false });
    started.resolve();
    return new Promise<never>(() => undefined);
  },
});

try {
  await started.promise;
  const abortedAt = clock;
  controller.abort();
  const result = await running;
  assert.equal(result.result.state, "handed-back");
  assert.equal(killed, true, "cutting the step stops its abandoned child");
  const record = JSON.parse(readFileSync(leanStateFile(repoRoot, ON_ISSUE), "utf8")) as {
    steps?: Array<{ state?: string; progress?: Record<string, unknown>; outcome?: unknown }>;
  };
  const direct = record.steps?.find((step) => step.state === "direct");
  const progress = (direct?.outcome ?? direct?.progress) as
    | { child?: { alive?: boolean }; noChildSince?: number }
    | undefined;
  assert.equal(progress?.child?.alive, false);
  assert.equal(typeof progress?.noChildSince, "number");
  assert.ok(
    (progress?.noChildSince ?? 0) > abortedAt,
    "the no-child interval starts when the cut stops the child",
  );
  const before = readFileSync(leanStateFile(repoRoot, ON_ISSUE), "utf8");
  options?.onProgress?.({ ...emptyRunningState("developer"), done: false });
  assert.equal(readFileSync(leanStateFile(repoRoot, ON_ISSUE), "utf8"), before);
} finally {
  controller.abort();
  const result = await running;
  result.repository.dispose();
}

console.log("PASS test-lean-direct-cut-progress");
