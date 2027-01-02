/**
 * The closed vocabulary for a dispatch that ended without an answer.
 *
 * A process exit code is not a cause by itself: a failed spawn, a signal and
 * a clean child with no reply need different operator action. The spawn records
 * `started` and `terminal` once, at the process boundary; this module turns
 * those facts (and the existing kill/provider facts) into one cause and one
 * bounded sentence. A recorded pid or explicit terminal state is authoritative;
 * elapsed time is not. Legacy non-zero statuses remain readable, while zero and
 * known synthetic bound statuses are not promoted to process evidence.
 */
import {
  NO_OUTPUT_PLACEHOLDER,
  SYNTHETIC_BOUND_EXIT_CODES,
  isDispatchTerminal,
  legacyTerminal,
  realExitCode,
} from "./dispatch-process.ts";
import type { DispatchOutcomeFacts } from "./dispatch-process.ts";
import { isDispatchNoChildReason, noChildStartedResult } from "./dispatch-refusal.ts";
import { NO_TEXT_PLACEHOLDER } from "./lens-review-incomplete.ts";
import type {
  DispatchCause,
  DispatchNoChildReason,
  DispatchResult,
  DispatchTerminal,
} from "./types.ts";

export {
  dispatchResultForError,
  isDispatchStartedFailure,
  markDispatchStarted,
} from "./dispatch-error-cause.ts";
export {
  DISPATCH_NO_CHILD_REASONS,
  classifyNoChildReason,
  dispatchResultForFailure,
  isDispatchNoChildReason,
  isNoChildFailure,
  noChildStartedFailure,
  noChildStartedResult,
} from "./dispatch-refusal.ts";

export {
  NO_OUTPUT_PLACEHOLDER,
  isDispatchTerminal,
  realExitCode,
  terminalFromExit,
} from "./dispatch-process.ts";
export type { DispatchOutcomeFacts } from "./dispatch-process.ts";

const BOUND_KILL_CAUSES: ReadonlySet<string> = new Set([
  "timeout",
  "inactivity",
  "child-bound",
  "plan-timeout",
  "tool-inactivity",
  "no-progress",
  "stall",
]);

export const DISPATCH_CAUSES = [
  "output",
  "provider-error",
  "no-child-started",
  "child-exited-with-status",
  "child-killed-by-signal",
  "killed-at-bound",
  "ran-without-output",
  "reattached-without-replay",
] as const;

export function isDispatchCause(value: unknown): value is DispatchCause {
  return typeof value === "string" && (DISPATCH_CAUSES as readonly string[]).includes(value);
}

/** Placeholders are absence of answer text, not an answer of their own. */
export function isEmptyDispatchText(text: unknown): boolean {
  if (typeof text !== "string") return true;
  const trimmed = text.trim();
  return trimmed === "" || trimmed === NO_OUTPUT_PLACEHOLDER || trimmed === NO_TEXT_PLACEHOLDER;
}

/** Tool calls are output too; a placeholder beside them is not an empty dispatch. */
export function isEmptyDispatchResult(
  result: Partial<Pick<DispatchResult, "text" | "toolUses" | "observedToolCalls">>,
): boolean {
  return (
    isEmptyDispatchText(result.text) &&
    (result.toolUses?.length ?? 0) === 0 &&
    !result.observedToolCalls
  );
}

/**
 * Derive the cause from observable state, never from `ok` or elapsed time.
 * Empty legacy shapes without process evidence fall back to no-child-started.
 */
export function dispatchCause(result: DispatchOutcomeFacts): DispatchCause | undefined {
  if (result.cause === "reattached-without-replay") return result.cause;
  if (result.cause === "no-child-started") return "no-child-started";
  if (result.started === false && result.cause !== "provider-error") return "no-child-started";
  // A recorded harness kill is process evidence and wins over provider or
  // output facts. The abort arm below handles a refusal before a pid exists.
  if (result.killCause !== undefined && result.killCause !== "abort") return "killed-at-bound";
  const terminal =
    result.terminal !== undefined && isDispatchTerminal(result.terminal)
      ? result.terminal
      : undefined;
  const legacy = legacyTerminal(result);
  const hasProcess =
    result.started === true ||
    (terminal !== undefined && terminal.kind !== "none") ||
    legacy !== undefined;
  const invalidStatus =
    result.started !== true &&
    terminal === undefined &&
    typeof result.exitCode === "number" &&
    (result.exitCode < 0 || SYNTHETIC_BOUND_EXIT_CODES.has(result.exitCode));
  const processCause = (): DispatchCause => {
    const processTerminal = terminal ?? legacy ?? { kind: "none" as const };
    if (result.killCause !== undefined) return "killed-at-bound";
    if (processTerminal.kind === "signal") return "child-killed-by-signal";
    if (processTerminal.kind === "status")
      return processTerminal.code !== 0 ? "child-exited-with-status" : "ran-without-output";
    return "ran-without-output";
  };
  if (result.killCause === "abort") {
    // A compiled driver can cancel after writing its own report. That prose is
    // not an empty child outcome, and elapsed time is not pid evidence.
    if (
      !isEmptyDispatchResult(result) &&
      !hasProcess &&
      !invalidStatus &&
      result.cause === undefined &&
      result.errorStop === undefined
    )
      return undefined;
    if (
      result.started === false ||
      (!hasProcess &&
        (invalidStatus || typeof result.exitCode === "number" || result.ms !== undefined))
    )
      return "no-child-started";
    return "killed-at-bound";
  }
  // Provider errors retain their established taxonomy, but never outrank a
  // recorded kill. A recorded non-output cause likewise survives partial text.
  if (result.cause === "provider-error" || result.errorStop) return "provider-error";
  if (result.started === false) return "no-child-started";
  if (result.cause !== undefined && result.cause !== "output") return result.cause;
  if (result.cause === "output") return "output";
  // A synthetic negative or old bound status is not process evidence, even
  // when a legacy result also lists tool calls. Do not let output hide it.
  if (invalidStatus) return "no-child-started";
  if (!isEmptyDispatchResult(result)) return "output";
  if (hasProcess) return processCause();
  // A real DispatchResult carries ms, which is enough to classify its empty
  // legacy shape as no-child-started without inventing a pid.
  if (
    result.ms !== undefined ||
    typeof result.exitCode === "number" ||
    result.killCause !== undefined
  )
    return "no-child-started";
  return undefined;
}

/** Clone without evaluating property getters, so hostile usage fields stay lazy. */
function editableResult(result: DispatchResult): DispatchResult {
  const descriptors = Object.getOwnPropertyDescriptors(result);
  for (const descriptor of Object.values(descriptors)) {
    if ("value" in descriptor) {
      descriptor.writable = true;
      descriptor.configurable = true;
    }
  }
  return Object.create(Object.getPrototypeOf(result), descriptors) as DispatchResult;
}

/** Fail closed at an operator boundary without inventing facts for the durable loader. */
export function withDispatchCauseFallback(result: DispatchResult): DispatchResult {
  // Ordinary non-empty legacy results keep their original bytes. Results with
  // a recorded failure, kill or process fact still need normalisation.
  const invalidLegacyStatus =
    typeof result.exitCode === "number" &&
    (result.exitCode < 0 ||
      (result.started !== true &&
        result.terminal === undefined &&
        SYNTHETIC_BOUND_EXIT_CODES.has(result.exitCode)));
  if (
    !isEmptyDispatchResult(result) &&
    result.started !== false &&
    result.cause === undefined &&
    result.killCause === undefined &&
    result.errorStop === undefined &&
    !invalidLegacyStatus
  )
    return result;
  const cause = dispatchCause(result);
  if (cause === undefined) return result;
  const next = editableResult(result);
  next.cause = cause;
  if (cause === "no-child-started") {
    next.started = false;
    next.terminal = { kind: "none" };
    next.exitCode = null;
    next.causeReason =
      result.causeReason ??
      (result.killCause === "abort" ? "aborted-before-start" : "spawn-refused");
    return next;
  }
  if (cause === "reattached-without-replay") {
    next.started = result.started ?? false;
    next.terminal = { kind: "none" };
    next.exitCode = null;
    next.causeReason = undefined;
    next.causeDetail = undefined;
    return next;
  }
  const explicitTerminal =
    result.terminal !== undefined && isDispatchTerminal(result.terminal)
      ? result.terminal
      : undefined;
  const processTerminal = explicitTerminal ?? legacyTerminal(result);
  const recordedKill = result.killCause !== undefined && result.killCause !== "abort";
  const started =
    result.started === true ||
    (result.started === undefined &&
      ((processTerminal !== undefined && processTerminal.kind !== "none") || recordedKill));
  next.started = started;
  next.terminal = processTerminal ?? { kind: "none" };
  next.exitCode = started && next.terminal.kind === "status" ? next.terminal.code : null;
  if (cause === "output" && !started) {
    // Parent-authored prose is not pid evidence. Do not turn it into a
    // started child merely because the text is non-empty.
    next.cause = "no-child-started";
    next.started = false;
    next.terminal = { kind: "none" };
    next.exitCode = null;
    next.causeReason = result.causeReason ?? "spawn-refused";
    return next;
  }
  next.causeReason = undefined;
  next.causeDetail = undefined;
  return next;
}

/** Whether an empty outcome is a failure rather than a clean silent completion. */
export function isEmptyDispatchFailure(result: DispatchResult): boolean {
  const normalized = withDispatchCauseFallback(result);
  // AC5: a legacy ok:true result keeps its settled/retry outcome. Its cause
  // is additional information, not a new failure decision.
  if (normalized.ok && normalized.killCause === undefined && normalized.errorStop === undefined)
    return false;
  return (
    isEmptyDispatchResult(normalized) &&
    normalized.cause !== "ran-without-output" &&
    normalized.cause !== "output"
  );
}

/** Whether a failed result has a specific cause even beside legacy tool output. */
export function hasDispatchFailureCause(result: DispatchOutcomeFacts): boolean {
  const cause = operatorCause(result);
  return result.ok === false && cause !== undefined && cause !== "output";
}

function operatorCause(result: DispatchOutcomeFacts): DispatchCause | undefined {
  return dispatchCause(result);
}

function reasonText(reason: DispatchNoChildReason | undefined): string {
  return (isDispatchNoChildReason(reason) ? reason : "spawn-refused").replaceAll("-", " ");
}

/** The operator-facing sentence shared by reports, lifecycle rows and handbacks. */
export function dispatchCauseText(result: DispatchOutcomeFacts): string {
  const cause = operatorCause(result);
  if (cause === undefined) return "dispatch ended without a recorded cause";
  switch (cause) {
    case "no-child-started":
      return `no child started (${reasonText(result.causeReason)})`;
    case "child-exited-with-status": {
      const code = realExitCode(result);
      return code === null
        ? "child exited with a non-zero status and printed nothing"
        : `child exited with status ${String(code)} and printed nothing`;
    }
    case "child-killed-by-signal":
      return `child killed by signal ${result.terminal?.kind === "signal" ? result.terminal.signal : "unknown"} and printed nothing`;
    case "killed-at-bound": {
      const killCause = result.killCause;
      if (killCause !== undefined && !BOUND_KILL_CAUSES.has(killCause))
        return `child killed by pi-rukas (${killCause}) and printed nothing`;
      return `child killed at its bound${killCause ? ` (${killCause})` : ""} and printed nothing`;
    }
    case "ran-without-output":
      return "child ran and printed nothing";
    case "reattached-without-replay":
      return "re-attached without replay and printed nothing";
    case "provider-error":
      return "provider error and printed nothing";
    case "output":
      return "child produced output";
  }
}

/** Render an exit only when the spawn recorded a real status; otherwise name the outcome. */
export function dispatchExitText(result: DispatchOutcomeFacts): string {
  const code = realExitCode(result);
  if (code !== null) return `exit ${String(code)}`;
  const invalidStatus =
    typeof result.exitCode === "number" &&
    (result.exitCode < 0 ||
      (result.started !== true &&
        result.terminal === undefined &&
        SYNTHETIC_BOUND_EXIT_CODES.has(result.exitCode)));
  if (
    isEmptyDispatchResult(result) ||
    invalidStatus ||
    result.started === false ||
    (isDispatchCause(result.cause) && result.cause !== "output")
  )
    return dispatchCauseText(result);
  return "process ended without a real exit status";
}

/** Body text for an empty result, retaining the established placeholder for a clean silent run. */
export function dispatchEmptyBody(result: DispatchOutcomeFacts, forceCause = false): string {
  const cause = operatorCause(result);
  if (!forceCause && !isEmptyDispatchResult(result)) return result.text?.trim() ?? "";
  if (cause === undefined) return NO_OUTPUT_PLACEHOLDER;
  const sentence = dispatchCauseText(result);
  const original = typeof result.text === "string" ? result.text.trim() : "";
  const placeholder = original === NO_TEXT_PLACEHOLDER ? original : NO_OUTPUT_PLACEHOLDER;
  return !forceCause && cause === "ran-without-output" ? `${placeholder} — ${sentence}` : sentence;
}

/** Alias with a verb for callers that format rather than classify. */
export function formatDispatchCause(result: DispatchResult): string {
  return dispatchCauseText(result);
}

/** Attach the single spawn site's facts without trusting a hand-built exit code. */
export function withDispatchOutcome(
  result: DispatchResult,
  started: boolean,
  terminal: DispatchTerminal,
  error?: unknown,
  aborted = false,
  preserveNonEmpty = true,
): DispatchResult {
  const reattached = result.cause === "reattached-without-replay";
  const invalidLegacyStatus =
    typeof result.exitCode === "number" &&
    (result.exitCode < 0 ||
      (!started &&
        result.terminal === undefined &&
        SYNTHETIC_BOUND_EXIT_CODES.has(result.exitCode)));
  if (
    preserveNonEmpty &&
    started &&
    !reattached &&
    !isEmptyDispatchResult(result) &&
    result.cause === undefined &&
    !invalidLegacyStatus
  )
    return result;
  const nextTerminal =
    !started || reattached || !isDispatchTerminal(terminal) ? { kind: "none" as const } : terminal;
  const exitCode =
    started && nextTerminal.kind === "status" && !reattached ? nextTerminal.code : null;
  const next: DispatchResult = {
    ...result,
    ok: started ? result.ok : false,
    started,
    terminal: nextTerminal,
    exitCode,
  };
  next.cause = reattached
    ? "reattached-without-replay"
    : dispatchCause({ ...next, cause: undefined });
  if (!started && error !== undefined) {
    const refusal = noChildStartedResult(result.role, error, result.ms, aborted);
    next.cause = refusal.cause;
    next.causeReason = refusal.causeReason;
    next.causeDetail = refusal.causeDetail;
    if (refusal.killCause !== undefined) next.killCause = refusal.killCause;
  }
  if (next.cause === "no-child-started" && next.causeReason === undefined)
    next.causeReason = "spawn-refused";
  if (next.cause !== "no-child-started") {
    next.causeReason = undefined;
    next.causeDetail = undefined;
  }
  return next;
}
