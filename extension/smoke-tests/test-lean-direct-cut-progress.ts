#!/usr/bin/env bun
/** A cut direct step invalidates its child instead of leaving a live row behind. */

import { emptyRunningState } from "../src/progress.ts";
import { ON_NOW, runDirectCase } from "./lib/lean-direct-on-arm.ts";

let exit = 0;
function check(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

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
const running = runDirectCase({
  turns: [{}],
  signal: controller.signal,
  stepKillGraceMs: 20,
  now: () => ++clock,
  dispatch: async (spec, options) => {
    repoRoot = spec.cwd ?? "";
    options.onProgress?.({ ...emptyRunningState(spec.role), done: false });
    started.resolve();
    return new Promise<never>(() => undefined);
  },
});

try {
  await started.promise;
  controller.abort();
  const result = await running;
  const direct = result.stateFile.steps?.find((step) => step.state === "direct") as
    | { outcome?: Record<string, unknown>; progress?: Record<string, unknown> }
    | undefined;
  const progress = (direct?.outcome ?? direct?.progress) as
    | { child?: { alive?: boolean }; noChildSince?: number }
    | undefined;
  check(result.result.state === "handed-back", "the cut run settles");
  check(progress?.child?.alive === false, "the cut child is persisted as not live");
  check(typeof progress?.noChildSince === "number", "the cut child leaves a childless timestamp");
  check(repoRoot !== "", "the stub reached the direct dispatch");
} finally {
  controller.abort();
  const result = await running;
  result.repository.dispose();
}

process.exit(exit);
