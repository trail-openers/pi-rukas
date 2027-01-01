/**
 * refusal-loop-detector — per-child counts of guard-refused tool calls.
 *
 * A guard refusal is known only inside the child. This module is the pure
 * counter: one map entry per normalised (tool, arguments) fingerprint, with
 * no reset when a different call arrives. The child-side guard wrapper feeds
 * it; the parent reads the resulting JSONL log and owns the process kill.
 */

import { createHash } from "node:crypto";
import { sanitizeText } from "./dispatch-deck-line.ts";
import { normalizeFingerprint } from "./loop-detector.ts";
import { redactSecrets } from "./secret-patterns.ts";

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

/** Terminal-safe, secret-redacted, single-line command evidence, clipped to 120 characters. */
export function clipRefusalCommand(text: string): string {
  const clean = sanitizeText(redactSecrets(text).text).replace(/\s+/g, " ").trim();
  return clean.length <= REFUSAL_LOOP_COMMAND_MAX
    ? clean
    : `${clean.slice(0, REFUSAL_LOOP_COMMAND_MAX - 1)}…`;
}

// Ordinary command lines stay readable in reports. A literal line must consist
// only of known command words, flags, numbers, and path-like tokens; free-form
// prose is encoded so a refused command cannot inject a second report into the
// parent's context. Credentials are redacted first.
const REPORT_COMMAND_WORD =
  /^(?:git|gh|glab|bun|npm|pnpm|yarn|cargo|go|pytest|python3?|node|ls|cat|head|pwd|pr|merge|checks|run|test|build|status|add|commit|push|pull|checkout|switch|diff|log|show|help|version|init|clone|fetch|rebase|install|ci|lint|format)$/;

function reportCommandTokenSafe(token: string): boolean {
  return (
    REPORT_COMMAND_WORD.test(token) ||
    /^--?[A-Za-z0-9][A-Za-z0-9_-]*$/.test(token) ||
    /^\d+$/.test(token) ||
    /^[./][A-Za-z0-9_.-]+$/.test(token) ||
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/.test(token)
  );
}

/** Render command evidence without giving child-supplied prose report authority. */
export function reportRefusalCommand(text: string): string {
  const clean = clipRefusalCommand(text);
  if (clean.split(" ").every(reportCommandTokenSafe)) return clean;
  const prefix = "base64:";
  const encoded = Buffer.from(clean, "utf8").toString("base64");
  return `${prefix}${encoded.slice(0, REFUSAL_LOOP_COMMAND_MAX - prefix.length)}`;
}

function collapseWhitespace(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** Canonicalise key order and whitespace before the shared path redaction. */
function canonicalArgs(args: unknown): unknown {
  if (typeof args === "string") {
    try {
      const parsed = JSON.parse(args) as unknown;
      if (parsed !== null && typeof parsed === "object") return canonicalArgs(parsed);
    } catch {
      // Ordinary command strings are not JSON; normalize them as text below.
    }
    return collapseWhitespace(args);
  }
  if (args === null || typeof args !== "object") return args;
  const seen = new WeakSet<object>();
  try {
    const canonical = JSON.stringify(args, (_key, value) => {
      if (typeof value === "string") return collapseWhitespace(value);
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
    return typeof canonical === "string" ? canonical : args;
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
      // Hash the normalized fingerprint rather than persisting raw arguments:
      // redaction alone would merge distinct calls that differ only by secret.
      const normalized = normalizeFingerprint(tool, canonicalArgs(args), pathRegistry);
      const fingerprint = createHash("sha256").update(normalized).digest("hex");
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
