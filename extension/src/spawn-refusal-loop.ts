/** Parent side of the guard-refusal cap: read the child log, steer, then kill. */

import { readFileSync } from "node:fs";
import type { SteerSource } from "./dispatch-steer.ts";
import {
  type RefusalLoopEntry,
  type RefusalLoopEvent,
  type RefusalLoopEvidence,
  createRefusalLoopCounter,
  refusalLoopEnabled,
  refusalLoopLogPath,
} from "./refusal-loop.ts";
import { trace } from "./trace.ts";

export interface RefusalLoopParent {
  /** Read newly appended records. Safe to call from the stdout hot path. */
  poll(): void;
  /** Inject one record directly; useful for non-file child transports and tests. */
  observe(entry: RefusalLoopEntry): void;
  killed(): boolean;
  evidence(): RefusalLoopEvidence | undefined;
  cleanup(): void;
}

export function createRefusalLoopParent(opts: {
  logDir?: string;
  onSteer?: (message: string, source: SteerSource) => void;
  writeSteer?: (message: string) => void;
  childExited: () => boolean;
  kill: () => void;
  pollMs?: number;
}): RefusalLoopParent {
  const counter = createRefusalLoopCounter();
  const logPath = opts.logDir ? refusalLoopLogPath(opts.logDir) : undefined;
  let offset = 0;
  let pending = Buffer.alloc(0);
  let killed = false;

  const handle = (event: RefusalLoopEvent | null): void => {
    if (!event || killed) return;
    const exited = opts.childExited();
    if (event.kind === "steer") {
      if (exited) return;
      try {
        if (opts.onSteer) opts.onSteer(event.text, "driver-refusal-loop");
        else opts.writeSteer?.(event.text);
      } catch (err) {
        trace(`refusal-loop: steer failed: ${String(err)}`);
      }
      return;
    }
    killed = true;
    if (exited) return;
    try {
      opts.kill();
    } catch (err) {
      // The structured cause and evidence remain useful even if the signal
      // could not be delivered to an already-reaped process.
      trace(`refusal-loop: kill failed: ${String(err)}`);
    }
  };

  const observe = (entry: RefusalLoopEntry, fromFile = false): void => {
    if (!refusalLoopEnabled() || killed) return;
    // File records are one refusal each. Replay them as records rather than
    // trusting a worker-local count; direct callers may supply either records
    // or a snapshot whose count is greater than one.
    handle(counter.observeEntry(entry, fromFile ? false : entry.count > 1));
  };

  const poll = (): void => {
    if (!logPath || !refusalLoopEnabled() || killed) return;
    let data: Buffer;
    try {
      data = readFileSync(logPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        trace(`refusal-loop: could not read child log: ${String(err)}`);
      }
      return;
    }
    if (data.length < offset) {
      offset = 0;
      pending = Buffer.alloc(0);
    }
    // Keep an incomplete UTF-8/JSON line as bytes until its newline arrives;
    // advancing a string offset here could split a multibyte character.
    pending = Buffer.concat([pending, data.subarray(offset)]);
    offset = data.length;
    let newline = pending.indexOf(0x0a);
    while (newline >= 0 && !killed) {
      const line = pending.subarray(0, newline).toString("utf8").trim();
      pending = pending.subarray(newline + 1);
      if (line) {
        try {
          observe(JSON.parse(line) as RefusalLoopEntry, true);
        } catch (err) {
          trace(`refusal-loop: malformed child log record: ${String(err)}`);
        }
      }
      newline = pending.indexOf(0x0a);
    }
  };

  const timer =
    logPath && opts.pollMs !== 0 && refusalLoopEnabled()
      ? setInterval(poll, opts.pollMs ?? 100)
      : undefined;
  timer?.unref();

  return {
    poll,
    observe,
    killed: () => killed,
    evidence: () => (killed ? counter.evidence() : undefined),
    cleanup: () => {
      if (timer) clearInterval(timer);
    },
  };
}
