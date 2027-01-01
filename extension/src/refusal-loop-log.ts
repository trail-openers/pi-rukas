/**
 * refusal-loop-log — the child-to-parent refusal channel and its cap monitor.
 *
 * The child appends one JSON line per guard refusal to its own temporary
 * directory, with a parent-readable fallback when that directory is unusable.
 * The parent reads those per-child files; it never guesses a refusal from an
 * isError tool result, so ordinary command failures stay uncounted.
 */

import type { ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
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
import { redactSecrets } from "./secret-patterns.ts";
import { killProcessTree } from "./spawn-kill.ts";
import { traceWarn } from "./trace.ts";

// Child temp env deliberately redirects TMPDIR to the per-spawn directory. The
// fallback must use one parent/child-shared root, not that redirected value.
const FALLBACK_TMP_ROOT = process.platform === "win32" ? os.tmpdir() : "/tmp";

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

/** A parent-readable fallback when the child's private temp directory is unusable. */
export function refusalLoopFallbackLogPath(pid: number | undefined): string | undefined {
  if (pid === undefined || !Number.isInteger(pid) || pid <= 0) return undefined;
  return path.join(FALLBACK_TMP_ROOT, `pi-rukas-refusal-loop-${String(pid)}.jsonl`);
}

/** Both channels are read by the parent; the fallback is only used on failure. */
export function refusalLoopLogPaths(
  childTmp: string | undefined,
  pid: number | undefined,
): string[] {
  const primary = refusalLoopLogPath(childTmp, pid);
  const fallback = refusalLoopFallbackLogPath(pid);
  return primary && fallback && primary !== fallback
    ? [primary, fallback]
    : [primary ?? fallback].filter((entry): entry is string => entry !== undefined);
}

/** Append one refusal without ever turning a logging fault into another block. */
export function appendRefusalLoopEntry(logPath: string, entry: RefusalLoopLogEntry): boolean {
  try {
    const safeEntry = {
      ...entry,
      fingerprint: redactSecrets(entry.fingerprint).text,
      ...(entry.command === undefined ? {} : { command: redactSecrets(entry.command).text }),
    };
    mkdirSync(path.dirname(logPath), { recursive: true });
    appendFileSync(logPath, `${JSON.stringify(safeEntry)}\n`);
    return true;
  } catch (err) {
    traceWarn(`refusal-loop: could not record refusal: ${String(err)}`);
    return false;
  }
}

/** Read complete JSON lines; a partially-written final line is ignored. */
export function readRefusalLoopEntries(logPath: string): RefusalLoopLogEntry[] {
  let text: string;
  try {
    text = readFileSync(logPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      traceWarn(`refusal-loop: could not read refusal log: ${String(err)}`);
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
        const fingerprint = redactSecrets(value.fingerprint).text;
        entries.push({
          tool: value.tool,
          fingerprint,
          count: value.count,
          command: redactSecrets(value.command || value.fingerprint).text,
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
  logPaths?: readonly string[];
  childExited: () => boolean;
  onSteer?: (message: string, source: SteerSource) => void;
  writeSteer?: (message: string) => void;
}): RefusalLoopMonitor {
  let steered = false;
  let killed = false;
  let evidence: RefusalLoopEvidence | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let cleanedUp = false;
  const logPaths = deps.logPaths ?? (deps.logPath ? [deps.logPath] : []);

  const startTimer = (): void => {
    if (cleanedUp || timer || logPaths.length === 0 || !refusalLoopEnabled() || deps.childExited())
      return;
    timer = setInterval(poll, 100);
    timer.unref();
  };

  const poll = (): void => {
    if (logPaths.length === 0 || !refusalLoopEnabled() || killed || deps.childExited()) return;
    startTimer();
    for (const logPath of logPaths) {
      for (const entry of readRefusalLoopEntries(logPath)) {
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
    }
  };

  if (logPaths.length > 0 && refusalLoopEnabled() && !deps.childExited()) startTimer();
  return {
    poll,
    killed: () => killed && refusalLoopEnabled(),
    evidence: () => (evidence ? { ...evidence } : undefined),
    cleanup: () => {
      cleanedUp = true;
      if (timer) clearInterval(timer);
      timer = undefined;
    },
  };
}
