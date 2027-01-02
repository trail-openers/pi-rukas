/** refusal-loop-one-shot — refusal supervision for resumed RPC children. */

import type { ChildProcess } from "node:child_process";
import {
  attachGateIntegrityChannel,
  captureGateIntegrity,
  mergeGateIntegrityEvents,
} from "./gate-integrity.ts";
import type { RefusalLoopEvidence } from "./refusal-loop-detector.ts";
import {
  createRefusalLoopMonitor,
  refusalLoopFallbackLogPath,
  refusalLoopLogPaths,
  refusalLoopTmpRoot,
} from "./refusal-loop-log.ts";
import { attachRefusalLoopSignal } from "./refusal-loop-signal.ts";
import { type OneShotChildRun, type OneShotSettle, runOneShotChild } from "./rpc-oneshot-child.ts";
import { childHasExited } from "./spawn-support.ts";
import type { GateIntegrityEvent } from "./types.ts";

export interface OneShotRefusalRun extends OneShotChildRun {
  refusalLoopEvidence?: RefusalLoopEvidence;
  gateIntegrityEvents?: GateIntegrityEvent[];
}

/** Run one RPC prompt with the same child-side refusal channel as a cap session. */
export async function runOneShotChildWithRefusalLoop(
  child: ChildProcess,
  prompt: string,
  settle: OneShotSettle,
  childTmp?: string,
): Promise<OneShotRefusalRun> {
  const fallbackRoot = refusalLoopTmpRoot();
  const channelEvents: GateIntegrityEvent[] = [];
  const detachIntegrity = attachGateIntegrityChannel(child, channelEvents);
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
  const detachSignal = attachRefusalLoopSignal(child, monitor.observe);
  try {
    const run = await runOneShotChild(child, prompt, settle);
    // Give a still-live child one final poll. An exited child keeps its own
    // result rather than being retroactively marked cap-killed.
    monitor.pollFinal();
    const evidence = monitor.evidence();
    const gateIntegrityEvents = mergeGateIntegrityEvents(
      channelEvents,
      captureGateIntegrity([childTmp]),
      captureGateIntegrity([process.env.PI_ENSEMBLE_WRITE_SCRATCH], child.pid),
    );
    return {
      ...run,
      ...(evidence === undefined ? {} : { refusalLoopEvidence: evidence }),
      ...(gateIntegrityEvents.length === 0 ? {} : { gateIntegrityEvents }),
    };
  } finally {
    detachIntegrity();
    detachSignal();
    monitor.cleanup();
  }
}
