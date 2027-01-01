/**
 * The cause of an empty dispatch outcome.
 *
 * A process status is evidence only when a child really existed. `started` and
 * `terminal` are recorded at the spawn seam; callers that rebuild a result must
 * supply them rather than infer a process from `ok` or a duration. The cause is
 * a closed vocabulary so every operator surface can render the same answer.
 */
import { NO_TEXT_PLACEHOLDER } from "./lens-review-incomplete.ts";
import type { DispatchResult } from "./types.ts";

export const DISPATCH_NO_CHILD_REASONS = [
  "guard-companion-missing",
  "live-spawn-forbidden",
  "spawn-refused",
  "preflight-failed",
  "reporter-extension-missing",
  "host-spawn-slot-refused",
  "job-table-full",
  "aborted-before-start",
] as const;
export type DispatchNoChildReason = (typeof DISPATCH_NO_CHILD_REASONS)[number];

export const DISPATCH_EMPTY_CAUSE = {
  GUARD_COMPANION_MISSING: "no-child-started:guard-companion-missing",
  LIVE_SPAWN_FORBIDDEN: "no-child-started:live-spawn-forbidden",
  SPAWN_REFUSED: "no-child-started:spawn-refused",
  PREFLIGHT_FAILED: "no-child-started:preflight-failed",
  REPORTER_EXTENSION_MISSING: "no-child-started:reporter-extension-missing",
  HOST_SPAWN_SLOT_REFUSED: "no-child-started:host-spawn-slot-refused",
  JOB_TABLE_FULL: "no-child-started:job-table-full",
  ABORTED_BEFORE_START: "no-child-started:aborted-before-start",
  CHILD_EXITED: "child-exited",
  CHILD_SIGNALLED: "child-signalled",
  CHILD_KILLED: "child-killed",
  RAN_WITHOUT_OUTPUT: "ran-without-output",
  REATTACHED_WITHOUT_REPLAY: "reattached-without-replay",
} as const;

export type DispatchEmptyCause = (typeof DISPATCH_EMPTY_CAUSE)[keyof typeof DISPATCH_EMPTY_CAUSE];
export const DISPATCH_EMPTY_CAUSE_VALUES = Object.values(
  DISPATCH_EMPTY_CAUSE,
) as DispatchEmptyCause[];

export type DispatchTerminal =
  | { kind: "status"; code: number }
  | { kind: "signal"; signal: string }
  | { kind: "none" };

export function isDispatchNoChildReason(value: unknown): value is DispatchNoChildReason {
  return (
    typeof value === "string" && DISPATCH_NO_CHILD_REASONS.includes(value as DispatchNoChildReason)
  );
}

export function isDispatchEmptyCause(value: unknown): value is DispatchEmptyCause {
  return (
    typeof value === "string" && DISPATCH_EMPTY_CAUSE_VALUES.includes(value as DispatchEmptyCause)
  );
}

/** Node reports an exit code only as a non-negative integer; anything else is not a process status. */
export function isRealExitCode(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Diagnostic text is bounded and single-line before it reaches a durable row or a terminal. */
export function normalizeDispatchCauseDetail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.replace(/\s+/g, " ").trim();
  return clean === "" ? undefined : clean.slice(0, 500);
}

export function terminalFromExit(
  code: number | null | undefined,
  signal: string | null | undefined,
): DispatchTerminal {
  if (typeof signal === "string" && signal !== "") return { kind: "signal", signal };
  if (isRealExitCode(code)) return { kind: "status", code };
  return { kind: "none" };
}

export function isDispatchTerminal(value: unknown): value is DispatchTerminal {
  return normaliseTerminal(value) !== undefined;
}

function normaliseTerminal(value: unknown): DispatchTerminal | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const terminal = value as Record<string, unknown>;
  if (terminal.kind === "none") return { kind: "none" };
  if (terminal.kind === "status" && isRealExitCode(terminal.code)) {
    return { kind: "status", code: terminal.code };
  }
  if (terminal.kind === "signal" && typeof terminal.signal === "string" && terminal.signal !== "") {
    return { kind: "signal", signal: terminal.signal };
  }
  return undefined;
}

/** True for the two existing placeholders as well as a literally empty result. */
export function isEmptyDispatchText(
  result: Pick<DispatchResult, "text" | "thinkingOnly">,
): boolean {
  const text = typeof result.text === "string" ? result.text.trim() : "";
  return (
    result.thinkingOnly === true ||
    text === "" ||
    text === "(no output)" ||
    text === NO_TEXT_PLACEHOLDER
  );
}

function reasonForCause(cause: DispatchEmptyCause): DispatchNoChildReason | undefined {
  const prefix = "no-child-started:";
  if (!cause.startsWith(prefix)) return undefined;
  const reason = cause.slice(prefix.length);
  return isDispatchNoChildReason(reason) ? reason : undefined;
}

function causeForReason(reason: DispatchNoChildReason): DispatchEmptyCause {
  switch (reason) {
    case "guard-companion-missing":
      return DISPATCH_EMPTY_CAUSE.GUARD_COMPANION_MISSING;
    case "live-spawn-forbidden":
      return DISPATCH_EMPTY_CAUSE.LIVE_SPAWN_FORBIDDEN;
    case "spawn-refused":
      return DISPATCH_EMPTY_CAUSE.SPAWN_REFUSED;
    case "preflight-failed":
      return DISPATCH_EMPTY_CAUSE.PREFLIGHT_FAILED;
    case "reporter-extension-missing":
      return DISPATCH_EMPTY_CAUSE.REPORTER_EXTENSION_MISSING;
    case "host-spawn-slot-refused":
      return DISPATCH_EMPTY_CAUSE.HOST_SPAWN_SLOT_REFUSED;
    case "job-table-full":
      return DISPATCH_EMPTY_CAUSE.JOB_TABLE_FULL;
    case "aborted-before-start":
      return DISPATCH_EMPTY_CAUSE.ABORTED_BEFORE_START;
  }
}

/** A result for a dispatch that never created a child. It deliberately has no exit code. */
export function makeNoChildResult(
  role: string,
  reason: DispatchNoChildReason,
  detail = "",
  ms = 0,
): DispatchResult {
  const causeDetail = normalizeDispatchCauseDetail(detail);
  return {
    role,
    ok: false,
    text: "",
    toolUses: [],
    ms,
    exitCode: null,
    started: false,
    terminal: { kind: "none" },
    cause: causeForReason(reason),
    causeReason: reason,
    ...(causeDetail === undefined ? {} : { causeDetail }),
    ...(reason === "aborted-before-start" ? { killCause: "abort" as const } : {}),
  };
}

/** Classify a thrown pre-spawn failure without treating its message as a process status. */
export function causeForSpawnError(error: unknown): DispatchNoChildReason {
  const message = error instanceof Error ? error.message : String(error);
  const text = message.toLowerCase();
  if (text.includes("forbid_live_spawn") || text.includes("live spawn forbidden")) {
    return "live-spawn-forbidden";
  }
  if (text.includes("child-guards") || text.includes("guard companion")) {
    return "guard-companion-missing";
  }
  if (
    text.includes("host-wide spawn") ||
    text.includes("host spawn slot") ||
    text.includes("slot wait")
  ) {
    return "host-spawn-slot-refused";
  }
  if (text.includes("job table") || text.includes("max jobs") || text.includes("cap 50")) {
    return "job-table-full";
  }
  if (text.includes("aborted") || text.includes("abort signal")) return "aborted-before-start";
  if (text.includes("reporter") && text.includes("missing")) return "reporter-extension-missing";
  if (text.includes("preflight")) return "preflight-failed";
  return "spawn-refused";
}

export function noChildResultFromError(role: string, error: unknown, ms = 0): DispatchResult {
  const reason = causeForSpawnError(error);
  const detail = error instanceof Error ? error.message : String(error);
  return makeNoChildResult(role, reason, detail, ms);
}

// A post-pid setup failure is still a started dispatch. Keep that fact beside
// the thrown error so the job/report layer cannot mislabel it as a refusal.
const startedSpawnErrors = new WeakSet<object>();

function errorObject(error: unknown): object | undefined {
  return typeof error === "object" && error !== null ? error : undefined;
}

/** Build the result for a rejected dispatch without losing its spawn facts. */
export function dispatchResultFromError(role: string, error: unknown, ms = 0): DispatchResult {
  const object = errorObject(error);
  if (object === undefined || !startedSpawnErrors.has(object)) {
    return noChildResultFromError(role, error, ms);
  }
  const detail = error instanceof Error ? error.message : String(error);
  return {
    role,
    ok: false,
    text: "",
    toolUses: [],
    ms,
    exitCode: null,
    started: true,
    terminal: { kind: "none" },
    cause: DISPATCH_EMPTY_CAUSE.RAN_WITHOUT_OUTPUT,
    causeDetail: normalizeDispatchCauseDetail(detail),
  };
}

/**
 * Run one spawn chain, turning pre-pid throws into a no-child result. The
 * explicit rethrow arm preserves the legacy direct-spawn rejection contract;
 * injected process seams use the result cause instead.
 */
export async function withDispatchSpawnCause(
  role: string,
  work: (onChildStarted: () => void) => Promise<DispatchResult>,
  opts: { rethrowWithoutInjection?: boolean } = {},
): Promise<DispatchResult> {
  const startedAt = Date.now();
  let childStarted = false;
  try {
    return await work(() => {
      childStarted = true;
    });
  } catch (error) {
    if (!childStarted && opts.rethrowWithoutInjection !== true) {
      return noChildResultFromError(role, error, Date.now() - startedAt);
    }
    if (!childStarted && opts.rethrowWithoutInjection === true) throw error;
    const object = errorObject(error);
    if (object !== undefined) startedSpawnErrors.add(object);
    throw error;
  }
}

/**
 * Record the real process terminal state when an empty outcome or an existing
 * spawn record needs it; ordinary replies keep their established shape.
 */
export function recordSpawnTerminal(
  result: DispatchResult,
  exitCode: number | null,
  signalCode: NodeJS.Signals | null,
): DispatchResult {
  if (
    isEmptyDispatchText(result) ||
    result.started !== undefined ||
    result.terminal !== undefined
  ) {
    result.started = true;
    result.terminal = terminalFromExit(exitCode, signalCode);
    if (signalCode !== null) result.signalCode = signalCode;
  }
  return finalizeDispatchResult(result);
}

const LEGACY_PROCESS_MS = 50;

function inferStarted(result: DispatchResult): boolean {
  if (typeof result.started === "boolean") return result.started;
  // A terminal record is already process evidence. For older callers which
  // predate `started`, a real process status (or a recorded kill/signal) is
  // also evidence once the dispatch is not in the field run's fast-empty
  // window. A recorded non-abort kill is itself evidence that a child existed.
  // A duration or `ok` alone never proves that a child exists.
  const terminal = normaliseTerminal(result.terminal);
  if (terminal?.kind === "status" || terminal?.kind === "signal") return true;
  if (result.killCause !== undefined && result.killCause !== "abort") return true;
  if (result.ms < LEGACY_PROCESS_MS) return false;
  return (
    isRealExitCode(result.exitCode) ||
    result.signalCode !== undefined ||
    result.signal !== undefined ||
    (result.killCause !== undefined && result.killCause !== "abort")
  );
}

/**
 * Fill the observable facts used by every empty-outcome reader. Invalid numeric
 * statuses are removed, never passed through as though Node had reported them.
 */
export function finalizeDispatchResult(result: DispatchResult): DispatchResult {
  if (!isEmptyDispatchText(result)) {
    // Non-empty results keep their caller's spawn facts and real status. Only
    // an invalid numeric status is removed; never infer a pid from a fast stub.
    const reattached = result.cause === DISPATCH_EMPTY_CAUSE.REATTACHED_WITHOUT_REPLAY;
    result.cause = undefined;
    result.causeReason = undefined;
    result.causeDetail = undefined;
    if (!isRealExitCode(result.exitCode)) result.exitCode = null;
    if (result.terminal !== undefined && !isDispatchTerminal(result.terminal)) {
      result.terminal = undefined;
    }
    if (reattached) {
      result.started = false;
      result.terminal = { kind: "none" };
      result.exitCode = null;
    }
    return result;
  }
  const started = inferStarted(result);
  let terminal = normaliseTerminal(result.terminal);
  if (terminal === undefined) {
    terminal = terminalFromExit(
      isRealExitCode(result.exitCode) ? result.exitCode : null,
      result.signalCode ?? result.signal,
    );
  }
  if (started === false) terminal = { kind: "none" };
  if (terminal.kind === "status") {
    result.exitCode = terminal.code;
  } else if (!started || terminal.kind === "signal" || !isRealExitCode(result.exitCode)) {
    result.exitCode = null;
  }
  result.started = started;
  result.terminal = terminal;
  if (result.signalCode !== undefined && terminal.kind !== "signal") result.signalCode = undefined;
  if (result.signal !== undefined && terminal.kind !== "signal") result.signal = undefined;

  const explicit = isDispatchEmptyCause(result.cause) ? result.cause : undefined;
  if (explicit === DISPATCH_EMPTY_CAUSE.REATTACHED_WITHOUT_REPLAY) {
    result.cause = explicit;
    result.causeReason = undefined;
    result.started = false;
    result.terminal = { kind: "none" };
    result.exitCode = null;
    result.signalCode = undefined;
    result.signal = undefined;
    return result;
  }
  if (!started) {
    const reason = isDispatchNoChildReason(result.causeReason)
      ? result.causeReason
      : explicit !== undefined
        ? (reasonForCause(explicit) ?? "spawn-refused")
        : result.killCause === "abort"
          ? "aborted-before-start"
          : "spawn-refused";
    result.cause = causeForReason(reason);
    result.causeReason = reason;
    result.exitCode = null;
    return result;
  }
  if (result.killCause !== undefined) {
    result.cause = DISPATCH_EMPTY_CAUSE.CHILD_KILLED;
  } else if (terminal.kind === "signal") {
    result.cause = DISPATCH_EMPTY_CAUSE.CHILD_SIGNALLED;
  } else if (terminal.kind === "status" && terminal.code !== 0) {
    result.cause = DISPATCH_EMPTY_CAUSE.CHILD_EXITED;
  } else {
    result.cause = DISPATCH_EMPTY_CAUSE.RAN_WITHOUT_OUTPUT;
  }
  return result;
}

/** Read the cause without mutating a caller-owned result. */
export function classifyDispatchEmptyCause(result: DispatchResult): DispatchEmptyCause | undefined {
  if (!isEmptyDispatchText(result)) return undefined;
  if (result.cause === DISPATCH_EMPTY_CAUSE.REATTACHED_WITHOUT_REPLAY) {
    const copy = { ...result };
    return finalizeDispatchResult(copy).cause;
  }
  const copy = { ...result };
  return finalizeDispatchResult(copy).cause;
}

const REASON_WORDS: Record<DispatchNoChildReason, string> = {
  "guard-companion-missing": "guard companion missing",
  "live-spawn-forbidden": "live spawn forbidden",
  "spawn-refused": "spawn refused",
  "preflight-failed": "preflight failure",
  "reporter-extension-missing": "reporter extension missing",
  "host-spawn-slot-refused": "host spawn slot refused",
  "job-table-full": "job table full",
  "aborted-before-start": "aborted before start",
};

/** The one operator-facing sentence for a closed-set cause. */
export function formatDispatchCause(cause: DispatchEmptyCause, detail?: string): string {
  const reason = reasonForCause(cause);
  const detailText = normalizeDispatchCauseDetail(detail);
  if (reason !== undefined) {
    const suffix = detailText ? ` (${detailText.slice(0, 200)})` : "";
    return `no child started (${REASON_WORDS[reason]})${suffix}`;
  }
  switch (cause) {
    case DISPATCH_EMPTY_CAUSE.CHILD_EXITED:
      return "child exited with a non-zero status and printed nothing";
    case DISPATCH_EMPTY_CAUSE.CHILD_SIGNALLED:
      return `child was killed by an outside signal${detailText ? ` (${detailText.slice(0, 200)})` : ""} and printed nothing`;
    case DISPATCH_EMPTY_CAUSE.CHILD_KILLED:
      return `child was killed at its bound${detailText ? ` (${detailText.slice(0, 200)})` : ""} and printed nothing`;
    case DISPATCH_EMPTY_CAUSE.RAN_WITHOUT_OUTPUT:
      return "child ran and printed nothing";
    case DISPATCH_EMPTY_CAUSE.REATTACHED_WITHOUT_REPLAY:
      return "re-attached without replay";
    default:
      return "dispatch produced no output";
  }
}

/** The real terminal detail for a cause, or the diagnostic detail for a refusal. */
export function dispatchCauseDetail(result: DispatchResult): string | undefined {
  const cause = classifyDispatchEmptyCause(result);
  if (cause === undefined) return undefined;
  if (cause === DISPATCH_EMPTY_CAUSE.CHILD_EXITED && isRealExitCode(result.exitCode)) {
    return `exit ${String(result.exitCode)}`;
  }
  if (cause === DISPATCH_EMPTY_CAUSE.CHILD_SIGNALLED) {
    return result.terminal?.kind === "signal" ? result.terminal.signal : result.signalCode;
  }
  if (cause === DISPATCH_EMPTY_CAUSE.CHILD_KILLED) return result.killCause;
  return result.causeDetail;
}

/** Render a result's cause with its real terminal detail, never an invented status. */
export function dispatchCauseText(result: DispatchResult): string | undefined {
  const cause = classifyDispatchEmptyCause(result);
  if (cause === undefined) return undefined;
  const own = formatDispatchCause(cause, dispatchCauseDetail(result));
  return result.previousCause === undefined
    ? own
    : `${own}; first dispatch: ${formatDispatchCause(result.previousCause)}`;
}
