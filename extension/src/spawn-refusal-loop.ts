/** spawn-refusal-loop — attach the child refusal monitor to one cap session. */

import type { ChildProcess } from "node:child_process";
import type { SteerSource } from "./dispatch-steer.ts";
import {
  createRefusalLoopMonitor,
  refusalLoopFallbackLogPath,
  refusalLoopLogPaths,
  refusalLoopTmpRoot,
} from "./refusal-loop-log.ts";
import type { CapSession } from "./spawn-caps.ts";

/** Keep the existing caps' ops exemption; only this separate monitor covers ops. */
export function armRefusalLoop(
  caps: CapSession,
  deps: {
    child: ChildProcess;
    childTmp?: string;
    pid?: number;
    refusalLoopTmp?: string;
    childExited: () => boolean;
    onSteer?: (message: string, source: SteerSource) => void;
    writeSteer?: (message: string) => void;
  },
): CapSession {
  const fallbackRoot = refusalLoopTmpRoot(deps.refusalLoopTmp);
  const monitor = createRefusalLoopMonitor({
    child: deps.child,
    logPaths: refusalLoopLogPaths(deps.childTmp, deps.pid, fallbackRoot),
    childExited: deps.childExited,
    onSteer: deps.onSteer,
    writeSteer: deps.writeSteer,
    cleanupLogPath: refusalLoopFallbackLogPath(deps.pid, deps.childTmp, fallbackRoot),
  });
  return {
    ...caps,
    refusalLoopPoll: monitor.poll,
    refusalLoopPollFinal: monitor.pollFinal,
    refusalLoopObserve: monitor.observe,
    refusalLoopKilled: monitor.killed,
    refusalLoopEvidence: monitor.evidence,
    loopEvidence: () => {
      const cause = caps.killCause();
      if (cause === "loop") return caps.loopEvidence();
      return monitor.killed() ? monitor.evidence() : caps.loopEvidence();
    },
    killCause: () => {
      const cause = caps.killCause();
      if (cause === "loop") return cause;
      return monitor.killed() ? "refusal-loop" : cause;
    },
    cleanup: () => {
      monitor.cleanup();
      caps.cleanup();
    },
  };
}
