import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { emptyRunningState } from "../src/progress.ts";
import { armCapSession, declareKillFlags } from "../src/spawn-watchdog.ts";
import { withEnv } from "./lib/env-scope.ts";

const tmp = mkdtempSync(path.join(os.tmpdir(), "proof-refusal-log-spoof-"));
const signals: string[] = [];
const child = {
  pid: process.pid,
  exitCode: null,
  signalCode: null,
  stdin: { write: () => true },
  on: () => undefined,
  kill: (signal: string) => signals.push(signal),
};
try {
  await withEnv({
    PI_ENSEMBLE_CHILD_TMP: tmp,
    PI_ENSEMBLE_REFUSAL_LOOP_TMP: tmp,
    PI_ENSEMBLE_DISPATCH_CAPS: "1",
    PI_ENSEMBLE_LOOP_DETECTOR: "1",
    PI_ENSEMBLE_REFUSAL_LOOP: "1",
  }, async () => {
    const caps = armCapSession(child as never, declareKillFlags(), {
      role: "ops",
      childTmp: tmp,
      runningState: emptyRunningState("ops"),
    } as never);
    try {
      // This is a child-writable file, not a guard-produced signal. A bash tool
      // running in the child can create it without any refused tool call.
      writeFileSync(
        path.join(tmp, `refusal-loop-${String(process.pid)}.jsonl`),
        `${JSON.stringify({ tool: "bash", fingerprint: "fp", count: 5, command: "printf allowed" })}\n`,
        { mode: 0o600 },
      );
      const seam = caps as unknown as {
        refusalLoopPoll?: () => void;
        refusalLoopKilled?: () => boolean;
      };
      seam.refusalLoopPoll?.();
      assert.equal(signals.length, 0, "a child-written log entry without a guard refusal must not kill the child");
      assert.notEqual(seam.refusalLoopKilled?.(), true, "an unauthenticated log entry must not produce a refusal-loop cap");
    } finally {
      caps.cleanup();
    }
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log("refusal log spoof check passed");
