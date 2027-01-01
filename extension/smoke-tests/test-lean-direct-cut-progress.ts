#!/usr/bin/env bun
/** A cut direct step drains its dispatch wrapper and persists a non-live child. */

import { readFileSync } from "node:fs";
import path from "node:path";
import { emptyRunningState } from "../src/progress.ts";
import { leanStateFile } from "../src/lean/state.ts";
import { ON_ISSUE, ON_NOW, runDirectCase } from "./lib/lean-direct-on-arm.ts";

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
  stepKillGraceMs: 50,
  now: () => {
    clock += 1_000;
    return clock;
  },
  dispatch: async (spec, options) => {
    repoRoot = path.resolve(spec.cwd ?? ".", "..", "..");
    options.onProgress?.({ ...emptyRunningState(spec.role), done: false });
    started.resolve();
    await new Promise<never>(() => undefined);
    return { role: spec.role, ok: true, text: "", toolUses: [] };
  },
});

try {
  await started.promise;
  controller.abort();
  const result = await running;
  check(result.result.state === "handed-back", "a cut direct step settles instead of abandoning the run");
  const record = JSON.parse(readFileSync(leanStateFile(repoRoot, ON_ISSUE), "utf8")) as {
    steps?: Array<{
      state?: string;
      outcome?: { child?: { alive?: boolean }; noChildSince?: number };
    }>;
  };
  const direct = record.steps?.find((step) => step.state === "direct");
  check(direct?.outcome?.child?.alive === false, "the cut child is persisted as not live");
  check(typeof direct?.outcome?.noChildSince === "number", "the cut child leaves a childless timestamp");
} finally {
  controller.abort();
  const result = await running;
  result.repository.dispose();
}

process.exit(exit);
