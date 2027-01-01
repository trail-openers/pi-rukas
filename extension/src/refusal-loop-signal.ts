/** refusal-loop-signal — the explicit child-to-parent refusal channel.
 *
 * A refusal is emitted only by the guard wrapper after it has seen a block
 * result. The parent consumes this stdout event directly; an arbitrary file
 * write (including a child-created JSONL log) is not sufficient to kill a
 * child. The JSONL files remain evidence and a local test seam.
 */

import type { ChildProcess } from "node:child_process";
import { writeSync } from "node:fs";
import {
  isStdoutTakenOver,
  writeRawStdout,
} from "../node_modules/@earendil-works/pi-coding-agent/dist/core/output-guard.js";
import type { RefusalLoopLogEntry } from "./refusal-loop-log.ts";
import { redactSecrets } from "./secret-patterns.ts";
import { attachNewlineLineReader } from "./stdout-line-split.ts";
import { traceWarn } from "./trace.ts";

export const REFUSAL_LOOP_SIGNAL_TYPE = "pi-rukas-refusal-loop";

function safeEntry(entry: RefusalLoopLogEntry): RefusalLoopLogEntry {
  return {
    tool: entry.tool,
    fingerprint: redactSecrets(entry.fingerprint).text,
    count: entry.count,
    ...(entry.command === undefined ? {} : { command: redactSecrets(entry.command).text }),
  };
}

/** Serialize the explicit signal without retaining secrets in the event. */
export function refusalLoopSignalLine(entry: RefusalLoopLogEntry): string {
  return `${JSON.stringify({ type: REFUSAL_LOOP_SIGNAL_TYPE, entry: safeEntry(entry) })}\n`;
}

/** Publish a guard-produced refusal on the child's raw stdout protocol channel. */
export function emitRefusalLoopSignal(entry: RefusalLoopLogEntry): void {
  try {
    const line = refusalLoopSignalLine(entry);
    // Pi's bundled RPC runtime has a separate output-guard module instance.
    // If it took over stdout but this helper cannot see that state, writing
    // fd 1 directly keeps the protocol event off the redirected stderr.
    if (process.env.PI_CODING_AGENT === "true" && !isStdoutTakenOver()) writeSync(1, line);
    else writeRawStdout(line);
  } catch (err) {
    traceWarn(`refusal-loop: could not publish refusal signal: ${String(err)}`);
  }
}

/** Extract and validate a refusal event from an already-parsed JSON value. */
export function refusalLoopEntryFromEvent(value: unknown): RefusalLoopLogEntry | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const event = value as {
    type?: unknown;
    entry?: {
      tool?: unknown;
      fingerprint?: unknown;
      count?: unknown;
      command?: unknown;
    };
  };
  const entry = event.entry;
  if (
    event.type !== REFUSAL_LOOP_SIGNAL_TYPE ||
    typeof entry !== "object" ||
    entry === null ||
    typeof entry.tool !== "string" ||
    typeof entry.fingerprint !== "string" ||
    typeof entry.count !== "number" ||
    !Number.isSafeInteger(entry.count) ||
    entry.count <= 0 ||
    (entry.command !== undefined && typeof entry.command !== "string")
  )
    return undefined;
  return safeEntry({
    tool: entry.tool,
    fingerprint: entry.fingerprint,
    count: entry.count,
    ...(entry.command === undefined ? {} : { command: entry.command }),
  });
}

function parseSignal(line: string): RefusalLoopLogEntry | undefined {
  try {
    return refusalLoopEntryFromEvent(JSON.parse(line) as unknown);
  } catch {
    return undefined;
  }
}

/** Observe complete signal lines without consuming the child's normal stdout. */
export function attachRefusalLoopSignal(
  child: ChildProcess,
  observe: (entry: RefusalLoopLogEntry) => void,
): () => void {
  const stdout = child.stdout;
  if (!stdout) return () => undefined;
  const reader = attachNewlineLineReader(stdout, (line) => {
    const entry = parseSignal(line);
    if (entry === undefined) return;
    try {
      observe(entry);
    } catch (err) {
      traceWarn(`refusal-loop: refusal signal observer failed: ${String(err)}`);
    }
  });
  return () => reader.close();
}
