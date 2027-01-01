/** spawn-refusal-loop — attach the child refusal monitor to one cap session. */

import type { ChildProcess } from "node:child_process";
import type { SteerSource } from "./dispatch-steer.ts";
import { refusalLoopEnabled } from "./refusal-loop-detector.ts";
import {
  createRefusalLoopMonitor,
  refusalLoopFallbackLogPath,
  refusalLoopLogPaths,
} from "./refusal-loop-log.ts";
import type { CapSession } from "./spawn-caps.ts";

/** Keep the existing caps' ops exemption; only this separate monitor covers ops. */
export function armRefusalLoop(
  caps: CapSession,
  deps: {
    child: ChildProcess;
    childTmp?: string;
    pid?: number;
    childExited: () => boolean;
    onSteer?: (message: string, source: SteerSource) => void;
    writeSteer?: (message: string) => void;
  },
): CapSession {
  const monitor = createRefusalLoopMonitor({
    child: deps.child,
    logPaths: refusalLoopLogPaths(deps.childTmp, deps.pid),
    childExited: deps.childExited,
    onSteer: deps.onSteer,
    writeSteer: deps.writeSteer,
    cleanupLogPath: refusalLoopFallbackLogPath(deps.pid, deps.childTmp),
  });
  return {
    ...caps,
    refusalLoopPoll: monitor.poll,
    refusalLoopKilled: monitor.killed,
    refusalLoopEvidence: monitor.evidence,
    killCause: () => {
      const cause = caps.killCause();
      if (cause === "loop") return cause;
      return monitor.killed() && refusalLoopEnabled() ? "refusal-loop" : cause;
    },
    cleanup: () => {
      monitor.cleanup();
      caps.cleanup();
    },
  };
}
