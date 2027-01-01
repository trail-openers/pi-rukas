/**
 * refusal-loop-log — the child-to-parent refusal channel and its cap monitor.
 *
 * The child appends one JSON line per guard refusal to its own temporary
 * directory. The parent reads that per-child file; it never guesses a refusal
 * from an isError tool result, so ordinary command failures stay uncounted.
 */

import type { ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SteerSource } from "./dispatch-steer.ts";
import {
  REFUSAL_LOOP_KILL_AT,
  REFUSAL_LOOP_STEER_AT,
  type RefusalLoopEvidence,
  clipRefusalCommand,
  refusalLoopEnabled,
  refusalLoopSteerText,
} from "./refusal-loop-detector.ts";
import { killProcessTree } from "./spawn-kill.ts";
import { trace, traceWarn } from "./trace.ts";

export interface RefusalLoopLogEntry {
  tool: string;
  fingerprint: string;
  count: number;
  command?: string;
}

/** The one file shared by a child and its parent for this spawn. */
export function refusalLoopLogPath(
  childTmp: string | undefined,
  pid: number | undefined,
): string | undefined {
  if (
    !childTmp ||
    !path.isAbsolute(childTmp) ||
    pid === undefined ||
    !Number.isInteger(pid) ||
    pid <= 0
  )
    return undefined;
  return path.join(childTmp, `refusal-loop-${String(pid)}.jsonl`);
}

/** Append one refusal without ever turning a logging fault into another block. */
export function appendRefusalLoopEntry(logPath: string, entry: RefusalLoopLogEntry): void {
  try {
    mkdirSync(path.dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
  } catch (err) {
    trace(`refusal-loop: could not record refusal: ${String(err)}`);
  }
}

/** Read complete JSON lines; a partially-written final line is ignored. */
export function readRefusalLoopEntries(logPath: string): RefusalLoopLogEntry[] {
  let text: string;
  try {
    text = readFileSync(logPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      trace(`refusal-loop: could not read refusal log: ${String(err)}`);
    }
    return [];
  }
  const entries: RefusalLoopLogEntry[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line) as Partial<RefusalLoopLogEntry>;
      if (
        typeof value.tool === "string" &&
        typeof value.fingerprint === "string" &&
        typeof value.count === "number" &&
        Number.isSafeInteger(value.count) &&
        value.count > 0 &&
        (value.command === undefined || typeof value.command === "string")
      ) {
        entries.push({
          tool: value.tool,
          fingerprint: value.fingerprint,
          count: value.count,
          command: value.command || value.fingerprint,
        });
      }
    } catch {
      // A writer may still be appending the last line on the next poll.
    }
  }
  return entries;
}

export interface RefusalLoopMonitor {
  poll(): void;
  killed(): boolean;
  evidence(): RefusalLoopEvidence | undefined;
  cleanup(): void;
}

/** Parent-side reaction to the child's refusal log. */
export function createRefusalLoopMonitor(deps: {
  child: ChildProcess;
  logPath?: string;
  childExited: () => boolean;
  onSteer?: (message: string, source: SteerSource) => void;
  writeSteer?: (message: string) => void;
}): RefusalLoopMonitor {
  let steered = false;
  let killed = false;
  let evidence: RefusalLoopEvidence | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let cleanedUp = false;

  const startTimer = (): void => {
    if (cleanedUp || timer || !deps.logPath || !refusalLoopEnabled() || deps.childExited()) return;
    timer = setInterval(poll, 100);
    timer.unref();
  };

  const poll = (): void => {
    if (!deps.logPath || !refusalLoopEnabled() || killed || deps.childExited()) return;
    startTimer();
    for (const entry of readRefusalLoopEntries(deps.logPath)) {
      if (entry.count >= REFUSAL_LOOP_STEER_AT && !steered) {
        steered = true;
        const text = refusalLoopSteerText(
          entry.tool,
          entry.count,
          entry.command || entry.fingerprint,
        );
        try {
          if (deps.onSteer) deps.onSteer(text, "driver-refusal-loop");
          else deps.writeSteer?.(text);
        } catch {
          // The stop below does not depend on a steer reaching a dead pipe.
        }
      }
      if (entry.count < REFUSAL_LOOP_KILL_AT || killed) continue;
      killed = true;
      evidence = {
        tool: entry.tool,
        count: entry.count,
        fingerprint: entry.fingerprint,
        command: clipRefusalCommand(entry.command || entry.fingerprint),
        kind: "refusal",
      };
      try {
        killProcessTree(deps.child);
      } catch (err) {
        traceWarn(`refusal-loop killProcessTree failed: ${String(err)}`);
      }
      return;
    }
  };

  if (deps.logPath && refusalLoopEnabled() && !deps.childExited()) startTimer();
  return {
    poll,
    killed: () => killed,
    evidence: () => (evidence ? { ...evidence } : undefined),
    cleanup: () => {
      cleanedUp = true;
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
