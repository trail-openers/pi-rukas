/**
 * Guard-refusal repetition cap.
 *
 * The guards run inside the child, so an ordinary parent `isError` result is
 * not evidence that a guard refused a call. Each child therefore wraps its
 * guard registrations and appends only actual `{block: true}` results to a
 * per-child JSONL file. The parent reads that file and owns the steer/kill.
 * Counts live for the whole child lifetime, keyed by a worker-independent
 * canonical identity; the normalised fingerprint remains report evidence and
 * another call never clears a command's count.
 */

import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { sanitizeForStorage } from "./dispatch-deck-line.ts";
import { normalizeFingerprint } from "./loop-detector.ts";
import { redactSecrets } from "./secret-patterns.ts";
import { trace } from "./trace.ts";

/** Steer at 3: early enough to stop a repeat of the field's 23-identical-refusal loop. */
export const REFUSAL_LOOP_STEER_AT = 3;
/** Stop at 5, below that field incident while leaving room for the steer. */
export const REFUSAL_LOOP_KILL_AT = 5;
/** Maximum repeated command length in a parent-visible report. */
export const REFUSAL_LOOP_COMMAND_CHARS = 120;

export const REFUSAL_LOOP_LOG_NAME = "refusal-loop.jsonl";

/** The refusal cap is independent of the ops exemption for the older caps. */
export function refusalLoopEnabled(): boolean {
  return (
    process.env.PI_ENSEMBLE_REFUSAL_LOOP !== "0" &&
    process.env.PI_ENSEMBLE_DISPATCH_CAPS !== "0" &&
    process.env.PI_ENSEMBLE_LOOP_DETECTOR !== "0"
  );
}

export function refusalLoopLogPath(dir: string): string {
  return path.join(dir, REFUSAL_LOOP_LOG_NAME);
}

/** One child-side refusal, without the guard's reason text. */
export interface RefusalLoopEntry {
  tool: string;
  fingerprint: string;
  /** Worker-independent identity for lifetime aggregation. */
  key?: string;
  count: number;
  command?: string;
  at?: number;
}

export interface RefusalLoopEvidence {
  tool: string;
  fingerprint: string;
  count: number;
  command: string;
}

export type RefusalLoopEvent =
  | (RefusalLoopEvidence & { kind: "steer"; text: string })
  | (RefusalLoopEvidence & { kind: "kill" });

export interface RefusalLoopCounter {
  /** Observe a guard decision. `refused=false` is an allowed call and is inert. */
  observe(tool: string, args: unknown, refused?: boolean): RefusalLoopEvent | null;
  /** Replay one record read from the child's log; does not write another record. */
  observeEntry(entry: RefusalLoopEntry, useEntryCount?: boolean): RefusalLoopEvent | null;
  /** Evidence from the stop threshold, if one fired. */
  evidence(): RefusalLoopEvidence | undefined;
}

function canonicalArgs(args: unknown, ancestors = new WeakSet<object>()): unknown {
  if (Array.isArray(args)) {
    if (ancestors.has(args)) return "[circular]";
    ancestors.add(args);
    const out = args.map((value) => canonicalArgs(value, ancestors));
    ancestors.delete(args);
    return out;
  }
  if (typeof args !== "object" || args === null) return args;
  if (ancestors.has(args)) return "[circular]";
  ancestors.add(args);
  const record = args as Record<string, unknown>;
  const out = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(record).sort()) out[key] = canonicalArgs(record[key], ancestors);
  ancestors.delete(args);
  return out;
}

function refusalFingerprint(tool: string, args: unknown, registry: Map<string, number>): string {
  let fingerprint: string;
  try {
    fingerprint = normalizeFingerprint(tool, canonicalArgs(args), registry);
  } catch {
    fingerprint = normalizeFingerprint(tool, stringifyArgs(args), registry);
  }
  return redactSecrets(fingerprint).text;
}

/** A stable identity for records crossing independent child workers. */
function refusalKey(tool: string, args: unknown): string {
  const canonical = canonicalArgs(args);
  let serialized: string;
  if (canonical == null) serialized = "";
  else if (typeof canonical === "string") serialized = canonical;
  else {
    try {
      serialized = JSON.stringify(canonical) ?? "";
    } catch {
      serialized = String(canonical);
    }
  }
  const digest = createHash("sha256").update(serialized).digest("hex");
  return `${tool}:${digest}`;
}

function stringifyArgs(args: unknown): string {
  if (args === undefined || args === null) return "";
  if (typeof args === "string") return args;
  try {
    return JSON.stringify(args) ?? "";
  } catch {
    return String(args);
  }
}

/** The useful command/argument text for a report, never the refusal reason. */
export function refusalCommand(tool: string, args: unknown): string {
  if (tool === "bash" && typeof args === "object" && args !== null) {
    const command = (args as { command?: unknown }).command;
    if (typeof command === "string") return redactSecrets(command).text;
  }
  return redactSecrets(stringifyArgs(args) || tool).text;
}

/** Terminal-safe, single-line command evidence clipped to the report budget. */
export function clipRefusalCommand(command: string): string {
  const clean = sanitizeForStorage(redactSecrets(command).text).replaceAll(/\s+/g, " ").trim();
  if (clean.length <= REFUSAL_LOOP_COMMAND_CHARS) return clean;
  return `${clean.slice(0, REFUSAL_LOOP_COMMAND_CHARS - 1).trimEnd()}…`;
}

export function refusalLoopSteerText(tool: string, count: number, command: string): string {
  return `the guard refused the same ${tool} call ${count} times: ${clipRefusalCommand(command)}. Retrying it again will end this run; change approach or stop.`;
}

function evidenceOf(entry: RefusalLoopEntry): RefusalLoopEvidence {
  return {
    tool: clipRefusalCommand(entry.tool),
    fingerprint: entry.fingerprint,
    count: entry.count,
    command: clipRefusalCommand(entry.command ?? entry.fingerprint),
  };
}

/**
 * Pure per-child counter. The optional writer is the child's log seam; the
 * parent uses the same state machine with `observeEntry` and no writer.
 */
export function createRefusalLoopCounter(
  opts: {
    write?: (entry: RefusalLoopEntry) => void;
  } = {},
): RefusalLoopCounter {
  const pathRegistry = new Map<string, number>();
  const counts = new Map<string, number>();
  let steered = false;
  let killed = false;
  let killEvidence: RefusalLoopEvidence | undefined;

  const record = (entry: RefusalLoopEntry, count: number, key: string): RefusalLoopEvent | null => {
    counts.set(key, count);
    const current = { ...entry, count };
    if (count >= REFUSAL_LOOP_KILL_AT && !killed) {
      killed = true;
      killEvidence = evidenceOf(current);
      return { kind: "kill", ...killEvidence };
    }
    if (count >= REFUSAL_LOOP_STEER_AT && !steered) {
      steered = true;
      const evidence = evidenceOf(current);
      return {
        kind: "steer",
        ...evidence,
        text: refusalLoopSteerText(evidence.tool, evidence.count, evidence.command),
      };
    }
    return null;
  };

  return {
    observe(tool, args, refused = true) {
      if (!refused) return null;
      const fingerprint = refusalFingerprint(tool, args, pathRegistry);
      const key = refusalKey(tool, args);
      const count = (counts.get(key) ?? 0) + 1;
      const entry: RefusalLoopEntry = {
        tool,
        fingerprint,
        key,
        count,
        command: refusalCommand(tool, args),
        at: Date.now(),
      };
      try {
        opts.write?.(entry);
      } catch (err) {
        trace(`refusal-loop: could not record refusal: ${String(err)}`);
      }
      return record(entry, count, key);
    },
    observeEntry(entry, useEntryCount = true) {
      if (
        typeof entry?.tool !== "string" ||
        typeof entry.fingerprint !== "string" ||
        (entry.command !== undefined && typeof entry.command !== "string") ||
        (entry.key !== undefined && typeof entry.key !== "string") ||
        !Number.isFinite(entry.count) ||
        entry.count < 1
      ) {
        return null;
      }
      const key = entry.key ?? entry.fingerprint;
      const count = useEntryCount
        ? Math.max(counts.get(key) ?? 0, entry.count)
        : (counts.get(key) ?? 0) + 1;
      return record(entry, count, key);
    },
    evidence: () => killEvidence,
  };
}

// Pi runs hooks serially. The active set also covers test harnesses that
// invoke sibling hooks concurrently for the same event object.
const activeRefusalEvents = new WeakSet<object>();

function isBlockResult(result: unknown): boolean {
  return (
    typeof result === "object" && result !== null && (result as { block?: unknown }).block === true
  );
}

/**
 * Wrap an ExtensionAPI without adding a tool_call hook. This is important:
 * Pi stops at the first blocking handler, and a separate observer hook could
 * never see that refusal. The wrapper sees every guard result instead,
 * including fail-closed wrappers and nested codemode calls.
 */
export function withRefusalLoopCounter(pi: ExtensionAPI): ExtensionAPI {
  if (typeof pi.on !== "function") return pi;
  const logDir = process.env.PI_ENSEMBLE_CHILD_TMP;
  const counter = createRefusalLoopCounter({
    write: (entry) => {
      if (!logDir) return;
      appendFileSync(refusalLoopLogPath(logDir), `${JSON.stringify(entry)}\n`, "utf8");
    },
  });
  const originalOn = pi.on;
  const wrapper = Object.create(pi) as Record<string, unknown>;
  Object.defineProperty(wrapper, "on", {
    configurable: true,
    enumerable: true,
    writable: true,
    value: (event: string, handler: unknown, ...rest: unknown[]) => {
      if (event === "tool_call" && typeof handler === "function") {
        const original = handler as (event: unknown, ctx: unknown) => unknown;
        const wrappedHandler = async (call: unknown, ctx: unknown): Promise<unknown> => {
          const result = await original(call, ctx);
          if (
            !isBlockResult(result) ||
            !refusalLoopEnabled() ||
            typeof call !== "object" ||
            call === null ||
            activeRefusalEvents.has(call)
          ) {
            return result;
          }
          activeRefusalEvents.add(call);
          queueMicrotask(() => activeRefusalEvents.delete(call));
          const toolCall = call as { toolName?: unknown; input?: unknown };
          try {
            counter.observe(
              typeof toolCall.toolName === "string" ? toolCall.toolName : "unknown",
              toolCall.input,
            );
          } catch (err) {
            // A counter fault must never turn an allowed call into a refusal.
            trace(`refusal-loop: counter failed: ${String(err)}`);
          }
          return result;
        };
        return (originalOn as (ev: string, h: unknown, ...r: unknown[]) => unknown).call(
          pi,
          event,
          wrappedHandler,
          ...rest,
        );
      }
      return (originalOn as (ev: string, h: unknown, ...r: unknown[]) => unknown).apply(pi, [
        event,
        handler,
        ...rest,
      ]);
    },
  });
  return wrapper as unknown as ExtensionAPI;
}
