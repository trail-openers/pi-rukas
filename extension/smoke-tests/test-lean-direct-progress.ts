#!/usr/bin/env bun
/** Mid-step visibility of the direct step's durable child and owner records. */

import { readFileSync } from "node:fs";
import path from "node:path";
import { emptyRunningState } from "../src/progress.ts";
import { leanStateFile } from "../src/lean/state.ts";
import { childReply } from "./lib/lean-direct-child-turn.ts";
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
  try {
    const record = JSON.parse(readFileSync(leanStateFile(repoRoot, ON_ISSUE), "utf8")) as {
      steps?: Array<Record<string, unknown>>;
      owner?: Record<string, unknown>;
    };
    return record.steps?.find(
      (step) => step.state === "direct" && step.outcome === undefined,
    ) as Record<string, unknown> | undefined;
  } catch {
    return undefined;
  }
}

try {
  await firstStarted.promise;
  const first = openDirectStep();
  const firstProgress = first?.progress as Record<string, unknown> | undefined;
  const firstChild = firstProgress?.child as Record<string, unknown> | undefined;
  check(firstChild?.role === "developer", "the open step names the developer role");
  check(firstChild?.attempt === 1, "the first dispatch is attempt one");
  check(
    typeof firstChild?.startedAt === "number" &&
      typeof firstChild?.lastActivityAt === "number" &&
      firstChild.lastActivityAt >= firstChild.startedAt,
    "the first child has a start and last-progress time",
  );
  check(firstChild?.alive === true, "the progressing stub child is live");
  check(firstProgress?.noChildSince === undefined, "a live child clears the childless timestamp");

  releaseFirst.resolve();
  await secondStarted.promise;
  const second = openDirectStep();
  const secondProgress = second?.progress as Record<string, unknown> | undefined;
  const secondChild = secondProgress?.child as Record<string, unknown> | undefined;
  check(secondChild?.attempt === 2, "the second dispatch advances the attempt mid-step");
  check(secondChild?.role === "developer", "the second child keeps its role");
  check(
    typeof secondChild?.startedAt === "number" && clock >= secondChild.startedAt,
    "the second child's age is readable from the injected clock",
  );
  check(secondChild?.lastActivityAt !== firstChild?.lastActivityAt, "turn progress is stamped again");

  const owner = JSON.parse(readFileSync(leanStateFile(repoRoot, ON_ISSUE), "utf8")) as {
    owner?: Record<string, unknown>;
  };
  check(owner.owner?.pid === process.pid, "the run record names its owning process");
  check(owner.owner?.alive === true, "the owning process is reported alive");
} finally {
  releaseFirst.resolve();
  releaseSecond.resolve();
  const result = await running;
  result.repository.dispose();
}

process.exit(exit);
