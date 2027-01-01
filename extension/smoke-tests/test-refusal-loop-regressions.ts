#!/usr/bin/env bun
/** Regressions for refusal-loop state, canonicalization, and log loss. */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ChildProgress } from "../src/child-progress.ts";
import {
  REFUSAL_LOOP_KILL_AT,
  createRefusalLoopDetector,
} from "../src/refusal-loop-detector.ts";
import { wrapGuardRefusals } from "../src/refusal-loop-guard.ts";
import {
  createRefusalLoopMonitor,
  readRefusalLoopEntries,
  refusalLoopFallbackLogPath,
  refusalLoopLogPath,
  refusalLoopLogPaths,
} from "../src/refusal-loop-log.ts";
import { emptyRunningState } from "../src/progress.ts";
import { runOneShotChildWithRefusalLoop } from "../src/refusal-loop-one-shot.ts";
import {
  attachRefusalLoopSignal,
  refusalLoopSignalLine,
} from "../src/refusal-loop-signal.ts";
import { InFlightTools, createStdoutLineHandler } from "../src/spawn-inflight.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeFakePi } from "./test-child-guards-helpers.ts";

// Repeated non-circular references must not be treated as circular references.
{
  const detector = createRefusalLoopDetector(() => true);
  const x = { v: 1 };
  const y = { v: 2 };
  for (let i = 0; i < REFUSAL_LOOP_KILL_AT; i++) {
    detector.observe(
      "codemode",
      i % 2 === 0 ? { a: y, b: x, c: x } : { a: y, b: x, c: y },
    );
  }
  assert.equal(detector.killTriggered(), false, "distinct alias-bearing calls share a fingerprint");
  assert.equal(detector.counts().size, 2, "the two distinct argument shapes must stay separate");
}

// The parent consumes explicit stdout signals, including split chunks, rather
// than trusting an arbitrary JSONL file written by the child.
{
  const stdout = new PassThrough();
  const signals: string[] = [];
  const child = {
    pid: process.pid,
    stdout,
    kill: (signal: string) => signals.push(signal),
    on: () => undefined,
    stdin: { write: () => true },
  } as never;
  const monitor = createRefusalLoopMonitor({ child, childExited: () => false });
  const detach = attachRefusalLoopSignal(child, monitor.observe);
  try {
    for (let i = 1; i <= REFUSAL_LOOP_KILL_AT; i++) {
      const line = refusalLoopSignalLine({
        tool: "bash",
        fingerprint: "stdout-fp",
        count: i,
        command: "allowed command forged as a file",
      });
      stdout.write(line.slice(0, 11));
      stdout.write(line.slice(11));
    }
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(monitor.killed(), true, "the explicit signal stops the child at N");
    assert.deepEqual(signals, ["SIGTERM"], "the explicit signal uses the normal child kill");
  } finally {
    detach();
    monitor.cleanup();
    stdout.destroy();
  }
}

// The normal spawn pump forwards the same explicit event to its cap session.
{
  const observed: unknown[] = [];
  const handler = createStdoutLineHandler({
    start: 0,
    inFlightTools: new InFlightTools(),
    childProgress: new ChildProgress(),
    appendStderr: () => undefined,
    runningState: emptyRunningState("ops"),
    caps: { refusalLoopObserve: (entry: unknown) => observed.push(entry) } as never,
    budgetProgress: {} as never,
    onAgentEnd: () => undefined,
  });
  handler(
    refusalLoopSignalLine({
      tool: "bash",
      fingerprint: "pump-fp",
      count: 1,
      command: "pump refusal",
    }),
  );
  assert.equal(observed.length, 1, "the normal spawn pump forwards refusal signals");
}

// One-shot children use the same explicit channel rather than their log file.
{
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  const signals: string[] = [];
  const child = {
    pid: process.pid,
    stdout,
    stderr,
    stdin,
    exitCode: null,
    signalCode: null,
    on: () => undefined,
    kill: (signal: string) => signals.push(signal),
  } as never;
  const run = await runOneShotChildWithRefusalLoop(child, "prompt", async () => {
    for (let i = 1; i <= REFUSAL_LOOP_KILL_AT; i++) {
      stdout.write(
        refusalLoopSignalLine({
          tool: "bash",
          fingerprint: "one-shot-fp",
          count: i,
          command: "one-shot refusal",
        }),
      );
    }
    await new Promise((resolve) => setImmediate(resolve));
    return { timedOut: false };
  });
  assert.equal(run.refusalLoopEvidence?.count, REFUSAL_LOOP_KILL_AT);
  assert.deepEqual(signals, ["SIGTERM"], "the one-shot monitor stops the child at N");
  stdout.destroy();
  stderr.destroy();
  stdin.destroy();
}

const tmp = mkdtempSync(path.join(os.tmpdir(), "refusal-loop-regression-"));
try {
  await withEnv(
    {
      PI_ENSEMBLE_CHILD_TMP: tmp,
      PI_ENSEMBLE_REFUSAL_LOOP_TMP: tmp,
      PI_ENSEMBLE_ROLE: "ops",
      PI_ENSEMBLE_REFUSAL_LOOP: undefined,
      PI_ENSEMBLE_DISPATCH_CAPS: undefined,
      PI_ENSEMBLE_LOOP_DETECTOR: undefined,
    },
    async () => {
      const primary = refusalLoopLogPath(tmp, process.pid)!;
      const fallback = refusalLoopFallbackLogPath(process.pid, tmp, tmp)!;
      rmSync(primary, { force: true });
      rmSync(fallback, { force: true });
      const fake = makeFakePi();
      const guarded = wrapGuardRefusals(fake as unknown as ExtensionAPI);
      guarded.on("tool_call", async () => ({ block: true, reason: "refused" }));
      const signals: string[] = [];
      const child = {
        pid: process.pid,
        kill: (signal: string) => signals.push(signal),
        on: () => undefined,
        stdin: { write: () => true },
      } as never;
      const monitor = createRefusalLoopMonitor({
        child,
        logPaths: refusalLoopLogPaths(tmp, process.pid, tmp),
        childExited: () => false,
        cleanupLogPath: fallback,
      });
      try {
        for (let i = 1; i <= REFUSAL_LOOP_KILL_AT; i++) {
          await fake.handlers.tool_call?.[0](
            {
              toolName: "bash",
              toolCallId: `deletion-${i}`,
              input: { command: "gh pr merge 5 --squash" },
            },
            {},
          );
          // The child may delete its primary log at any point, including after
          // the last refusal. The parent must still retain the whole-life count.
          if (i === 2 || i === REFUSAL_LOOP_KILL_AT) rmSync(primary, { force: true });
          monitor.poll();
        }
        const retained = readRefusalLoopEntries(fallback);
        assert.deepEqual(
          retained.map((entry) => entry.count),
          [1, 2, 3, 4, 5],
          "deleting the primary log must not erase or restart refusal evidence",
        );
        assert.equal(monitor.killed(), true, "the parent must stop the child after N refusals");
        assert.equal(monitor.evidence()?.count, REFUSAL_LOOP_KILL_AT);
        assert.deepEqual(signals, ["SIGTERM"], "the retained evidence causes one normal stop");
      } finally {
        monitor.cleanup();
      }
    },
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log("refusal-loop regressions green");
