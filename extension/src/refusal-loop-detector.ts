/**
 * refusal-loop-detector — per-child counts of guard-refused tool calls.
 *
 * A guard refusal is known only inside the child. This module is the pure
 * counter: one map entry per normalised (tool, arguments) fingerprint, with
 * no reset when a different call arrives. The child-side guard wrapper feeds
 * it; the parent reads the resulting JSONL log and owns the process kill.
 */

import { sanitizeText } from "./dispatch-deck-line.ts";
import { normalizeFingerprint } from "./loop-detector.ts";

/** The field incident repeated one refused command 23 times; steer before the stop. */
export const REFUSAL_LOOP_STEER_AT = 3;
/** The field incident repeated one refused command 23 times; stop at five, including non-adjacent repeats. */
export const REFUSAL_LOOP_KILL_AT = 5;

/** The display bound for a command in a dispatch report. */
export const REFUSAL_LOOP_COMMAND_MAX = 120;

/** The new stop is independent of the old loop detector's role and threshold caps. */
export function refusalLoopEnabled(): boolean {
  if (process.env.PI_ENSEMBLE_DISPATCH_CAPS === "0") return false;
  if (process.env.PI_ENSEMBLE_LOOP_DETECTOR === "0") return false;
  return process.env.PI_ENSEMBLE_REFUSAL_LOOP !== "0";
}

export interface RefusalLoopEvidence {
  tool: string;
  count: number;
  fingerprint: string;
  command: string;
  kind: "refusal";
}

export type RefusalLoopEvent =
  | {
      tool: string;
      count: number;
      fingerprint: string;
      command: string;
      kind: "steer";
      text: string;
    }
  | { tool: string; count: number; fingerprint: string; command: string; kind: "kill" };

export interface RefusalLoopObservation {
  tool: string;
  count: number;
  fingerprint: string;
  command: string;
}

export interface RefusalLoopDetector {
  observe(tool: string, args: unknown): RefusalLoopEvent | null;
  last(): RefusalLoopObservation | undefined;
  counts(): ReadonlyMap<string, number>;
  evidence(): RefusalLoopEvidence | undefined;
  killTriggered(): boolean;
  steerTriggered(): boolean;
}

/** Terminal-safe, single-line command evidence, clipped to 120 characters. */
export function clipRefusalCommand(text: string): string {
  const clean = sanitizeText(text).replace(/\s+/g, " ").trim();
  return clean.length <= REFUSAL_LOOP_COMMAND_MAX
    ? clean
    : `${clean.slice(0, REFUSAL_LOOP_COMMAND_MAX - 1)}…`;
}

/** Canonicalise object key order before the shared path-redaction fingerprint. */
function canonicalArgs(args: unknown): unknown {
  if (args === null || typeof args !== "object") return args;
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(args, (_key, value) => {
      if (value === null || typeof value !== "object") return value;
      if (seen.has(value)) return "[Circular]";
      seen.add(value);
      if (Array.isArray(value)) return value;
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, (value as Record<string, unknown>)[key]]),
      );
    });
  } catch {
    return args;
  }
}

function commandText(tool: string, args: unknown): string {
  if (args == null) return String(args);
  if (tool === "bash" && typeof args === "object" && args !== null) {
    const command = (args as { command?: unknown }).command;
    if (typeof command === "string") return command;
  }
  if (typeof args === "string") return args;
  try {
    return JSON.stringify(args) ?? "";
  } catch {
    return String(args);
  }
}

export function refusalLoopSteerText(tool: string, count: number, command: string): string {
  return `you have made the same refused ${tool} call ${String(count)} times (${clipRefusalCommand(command)}); stop retrying it. Retrying it again will end this run.`;
}

/** Create one counter for one child's whole life. */
export function createRefusalLoopDetector(
  enabled: () => boolean = refusalLoopEnabled,
): RefusalLoopDetector {
  const pathRegistry = new Map<string, number>();
  const counts = new Map<string, number>();
  let steered = false;
  let killed = false;
  let evidence: RefusalLoopEvidence | undefined;
  let lastObservation: RefusalLoopObservation | undefined;

  return {
    observe: (tool, args) => {
      if (!enabled()) return null;
      const fingerprint = normalizeFingerprint(tool, canonicalArgs(args), pathRegistry);
      const count = (counts.get(fingerprint) ?? 0) + 1;
      counts.set(fingerprint, count);
      const command = clipRefusalCommand(commandText(tool, args));
      const base = { tool, count, fingerprint, command };
      lastObservation = base;
      if (count >= REFUSAL_LOOP_KILL_AT && !killed) {
        killed = true;
        evidence = { ...base, kind: "refusal" };
        return { ...evidence, kind: "kill" };
      }
      if (count >= REFUSAL_LOOP_STEER_AT && !steered && !killed) {
        steered = true;
        return {
          ...base,
          kind: "steer",
          text: refusalLoopSteerText(tool, count, command),
        };
      }
      return null;
    },
    last: () => (lastObservation ? { ...lastObservation } : undefined),
    counts: () => new Map(counts),
    evidence: () => (evidence ? { ...evidence } : undefined),
    killTriggered: () => killed,
    steerTriggered: () => steered,
  };
}
