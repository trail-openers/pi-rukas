/** refusal-loop-one-shot — refusal supervision for resumed RPC children. */

import type { ChildProcess } from "node:child_process";
import type { RefusalLoopEvidence } from "./refusal-loop-detector.ts";
import {
  createRefusalLoopMonitor,
  refusalLoopFallbackLogPath,
  refusalLoopLogPaths,
  refusalLoopTmpRoot,
} from "./refusal-loop-log.ts";
import { type OneShotChildRun, type OneShotSettle, runOneShotChild } from "./rpc-oneshot-child.ts";
import { childHasExited } from "./spawn-support.ts";

export interface OneShotRefusalRun extends OneShotChildRun {
  refusalLoopEvidence?: RefusalLoopEvidence;
}

/** Run one RPC prompt with the same child-side refusal channel as a cap session. */
export async function runOneShotChildWithRefusalLoop(
  child: ChildProcess,
  prompt: string,
  settle: OneShotSettle,
  childTmp?: string,
): Promise<OneShotRefusalRun> {
  const fallbackRoot = refusalLoopTmpRoot();
  let exited = child.exitCode != null || child.signalCode != null;
  const markExited = (): void => {
    exited = true;
  };
  child.on("exit", markExited);
  child.on("error", markExited);
  const monitor = createRefusalLoopMonitor({
    child,
    logPaths: refusalLoopLogPaths(childTmp, child.pid, fallbackRoot),
    childExited: () => exited || childHasExited(undefined, child),
    writeSteer: (message) => {
      child.stdin?.write(`${JSON.stringify({ type: "steer", message })}\n`);
    },
    cleanupLogPath: refusalLoopFallbackLogPath(child.pid, childTmp, fallbackRoot),
  });
  try {
    const run = await runOneShotChild(child, prompt, settle);
    // The child may have written its final refusal and exited before the
    // monitor's first interval. Drain once more so that evidence is not lost.
    monitor.pollFinal();
    const evidence = monitor.evidence();
    return {
      ...run,
      ...(evidence === undefined ? {} : { refusalLoopEvidence: evidence }),
    };
  } finally {
    monitor.cleanup();
  }
}
