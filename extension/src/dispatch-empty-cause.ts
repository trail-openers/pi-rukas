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
  attachDispatchResult,
  dispatchResultForError,
  isDispatchStartedFailure,
} from "./dispatch-error-cause.ts";
import {
  SYNTHETIC_BOUND_EXIT_CODES,
  isDispatchTerminal,
  isStatusCode,
  legacyTerminal,
  realExitCode,
} from "./dispatch-process.ts";
import type { DispatchOutcomeFacts } from "./dispatch-process.ts";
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

export const NO_OUTPUT_PLACEHOLDER = "(no output)";

export {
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

export const DISPATCH_NO_CHILD_REASONS = [
  "guard-companion-missing",
  "live-spawn-forbidden",
  "spawn-refused",
  "preflight-failure",
  "reporter-extension-missing",
  "host-spawn-slot-refused",
  "job-table-full",
  "aborted-before-start",
] as const;

export function isDispatchCause(value: unknown): value is DispatchCause {
  return typeof value === "string" && (DISPATCH_CAUSES as readonly string[]).includes(value);
}

export function isDispatchNoChildReason(value: unknown): value is DispatchNoChildReason {
  return (
    typeof value === "string" && (DISPATCH_NO_CHILD_REASONS as readonly string[]).includes(value)
  );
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

/** Name the pre-spawn refusal without exposing an arbitrary thrown message as the enum. */
export function classifyNoChildReason(error: unknown, aborted = false): DispatchNoChildReason {
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();
  if (
    lower.includes("host-wide spawn") ||
    lower.includes("spawn slot") ||
    lower.includes("slot wait")
  )
    return "host-spawn-slot-refused";
  if (lower.includes("forbid_live_spawn") || lower.includes("live spawn"))
    return "live-spawn-forbidden";
  if (lower.includes("child-guards") || lower.includes("guard companion"))
    return "guard-companion-missing";
  if (lower.includes("reporter") && lower.includes("missing")) return "reporter-extension-missing";
  if (
    lower.includes("jobs already in flight") ||
    lower.includes("job table") ||
    lower.includes("would exceed cap")
  )
    return "job-table-full";
  if (lower.includes("preflight") || lower.includes("pre-flight")) return "preflight-failure";
  if (aborted || /\babort(?:ed|ing)?\b|\bcancell?ed\b/.test(lower)) return "aborted-before-start";
  return "spawn-refused";
}

/** Whether an error is recognisably a pre-process refusal, rather than an arbitrary job failure. */
export function isNoChildFailure(error: unknown): boolean {
  if (isDispatchStartedFailure(error)) return false;
  if (dispatchResultForError(error)?.cause === "no-child-started") return true;
  const message = error instanceof Error ? error.message : String(error);
  const spawnRefusal =
    /spawn\s+(?:failed|refused|enoent|exploded|error)|\bENOENT\b/i.test(message) ||
    /spawn\s+[A-Z][A-Z0-9_]+\b/.test(message);
  return (
    spawnRefusal ||
    /child-guards|guard companion|pre-?flight|forbid_live_spawn|live spawn|host-wide spawn|slot wait|jobs already in flight|job table|would exceed cap|unknown role|prompt file|stdio|reporter.*missing|aborted before start/i.test(
      message,
    )
  );
}

/** Build the result for a refusal before a child process exists. */
export function noChildStartedResult(
  role: string,
  error: unknown,
  ms: number,
  aborted = false,
): DispatchResult {
  const reason = classifyNoChildReason(error, aborted);
  const detail = (error instanceof Error ? error.message : String(error))
    .replace(/[\r\n]+/g, " ")
    .replace(/\p{Cc}/gu, "")
    .trim()
    .slice(-300)
    .trim();
  return {
    role,
    ok: false,
    text: "",
    toolUses: [],
    ms: Math.max(0, ms),
    exitCode: null,
    started: false,
    terminal: { kind: "none" },
    cause: "no-child-started",
    causeReason: reason,
    ...(detail ? { causeDetail: detail } : {}),
    ...(aborted ? { killCause: "abort" as const } : {}),
  };
}

/** Read an attached refusal, or classify a recognised pre-spawn error at a caller boundary. */
export function dispatchResultForFailure(
  error: unknown,
  role: string,
  ms: number,
  aborted = false,
): DispatchResult | undefined {
  const attached = dispatchResultForError(error);
  if (attached !== undefined) return attached;
  return isNoChildFailure(error) ? noChildStartedResult(role, error, ms, aborted) : undefined;
}

/** Annotate a recognised pre-spawn refusal and rethrow the original error object. */
export function noChildStartedFailure(
  role: string,
  error: unknown,
  ms: number,
  aborted = false,
): unknown {
  return attachDispatchResult(error, noChildStartedResult(role, error, ms, aborted));
}

/**
 * Derive the cause from observable state, never from `ok` or elapsed time.
 * Empty legacy shapes without process evidence fall back to no-child-started.
 */
export function dispatchCause(result: DispatchOutcomeFacts): DispatchCause | undefined {
  if (result.cause === "reattached-without-replay") return result.cause;
  // Provider errors retain their established taxonomy even when an older
  // caller did not record pid evidence; normalisation must be idempotent.
  if (result.cause === "provider-error" || result.errorStop) return "provider-error";
  if (result.cause === "no-child-started" || result.started === false) return "no-child-started";
  // A synthetic negative or old bound status is not process evidence, even
  // when a legacy result also lists tool calls. Do not let output hide it.
  if (
    result.started !== true &&
    result.terminal === undefined &&
    typeof result.exitCode === "number" &&
    (result.exitCode < 0 || SYNTHETIC_BOUND_EXIT_CODES.has(result.exitCode))
  )
    return "no-child-started";
  if (!isEmptyDispatchResult(result)) return "output";

  const terminal =
    result.terminal !== undefined && isDispatchTerminal(result.terminal)
      ? result.terminal
      : undefined;
  const legacy = legacyTerminal(result);
  if (
    result.started === true ||
    (terminal !== undefined && terminal.kind !== "none") ||
    legacy !== undefined
  ) {
    const processTerminal = terminal ?? legacy ?? { kind: "none" as const };
    if (result.killCause !== undefined) return "killed-at-bound";
    if (processTerminal.kind === "signal") return "child-killed-by-signal";
    if (processTerminal.kind === "status")
      return processTerminal.code !== 0 ? "child-exited-with-status" : "ran-without-output";
    return "ran-without-output";
  }
  // A negative number cannot be a Node process status. It is legacy caller
  // input, not evidence that a child ran.
  if (typeof result.exitCode === "number" && result.exitCode < 0) return "no-child-started";
  // A completely bare partial result has no outcome to classify. A real
  // DispatchResult also carries ms, which is enough to classify its empty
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
  // Non-empty legacy results keep their original shape. In particular, do
  // not add process metadata to every successful child and change golden
  // result bytes; only an empty outcome needs the new closed cause.
  const invalidLegacyStatus =
    typeof result.exitCode === "number" &&
    (result.exitCode < 0 ||
      (result.started !== true &&
        result.terminal === undefined &&
        SYNTHETIC_BOUND_EXIT_CODES.has(result.exitCode)));
  if (
    !isEmptyDispatchResult(result) &&
    result.started !== false &&
    result.cause !== "no-child-started" &&
    result.cause !== "reattached-without-replay" &&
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
  // A valid terminal or a legacy non-zero status is process evidence. Output
  // is evidence too, but non-empty results returned above keep their old shape.
  const processTerminal =
    legacyTerminal(result) ??
    (result.started === true && isStatusCode(result.exitCode)
      ? { kind: "status" as const, code: result.exitCode }
      : undefined);
  if (
    next.started === undefined &&
    (cause === "output" ||
      processTerminal !== undefined ||
      (next.terminal !== undefined &&
        next.terminal.kind !== "none" &&
        isDispatchTerminal(next.terminal)))
  ) {
    next.started = true;
    if (next.terminal === undefined || !isDispatchTerminal(next.terminal))
      next.terminal = processTerminal ?? { kind: "none" };
  }
  next.started ??= false;
  if (next.terminal === undefined || !isDispatchTerminal(next.terminal))
    next.terminal = processTerminal ?? { kind: "none" };
  if (next.started === true) {
    next.exitCode = next.terminal.kind === "status" ? next.terminal.code : null;
  } else {
    next.exitCode = null;
  }
  next.causeReason = undefined;
  next.causeDetail = undefined;
  return next;
}

/** Whether an empty outcome is a failure rather than a clean silent completion. */
export function isEmptyDispatchFailure(result: DispatchResult): boolean {
  const normalized = withDispatchCauseFallback(result);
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
