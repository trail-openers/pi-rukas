#!/usr/bin/env bun
/** Regressions for refusal-loop state, canonicalization, and log loss. */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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
