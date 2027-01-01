/**
 * The closed vocabulary for a dispatch that ended without an answer.
 *
 * A process exit code is not a cause by itself: a failed spawn, a signal and
 * a clean child with no reply all need different operator action. The spawn
 * records `started` and `terminal` once, at the process boundary; this module
 * turns those facts (and the existing kill/provider facts) into one cause and
 * one bounded sentence. No duration threshold is involved: only a recorded
 * pid can say that a child ran.
 */
import { NO_TEXT_PLACEHOLDER } from "./lens-review-incomplete.ts";
import type {
  DispatchCause,
  DispatchNoChildReason,
  DispatchResult,
  DispatchTerminal,
} from "./types.ts";

const startedFailures = new WeakSet<object>();

/** Mark an error raised after a pid was recorded, before it crosses a job boundary. */
export function markDispatchStarted(error: unknown): unknown {
  if (typeof error === "object" && error !== null) {
    startedFailures.add(error);
    return error;
  }
  const wrapped = new Error(String(error));
  startedFailures.add(wrapped);
  return wrapped;
}

/** Whether a rejection is known to have happened after a child was started. */
export function isDispatchStartedFailure(error: unknown): boolean {
  return typeof error === "object" && error !== null && startedFailures.has(error);
}

export const NO_OUTPUT_PLACEHOLDER = "(no output)";

/** The outcome facts readers need; legacy callers may omit unrelated result fields. */
export type DispatchOutcomeFacts = Pick<DispatchResult, "exitCode"> & Partial<DispatchResult>;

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

export function isDispatchTerminal(value: unknown): value is DispatchTerminal {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const terminal = value as Record<string, unknown>;
  if (terminal.kind === "none") return true;
  if (terminal.kind === "status")
    return (
      typeof terminal.code === "number" && Number.isInteger(terminal.code) && terminal.code >= 0
    );
  return (
    terminal.kind === "signal" &&
    typeof terminal.signal === "string" &&
    terminal.signal.length > 0 &&
    !/\p{Cc}/u.test(terminal.signal)
  );
}

/** Record the real process terminal state, refusing invented numeric statuses. */
export function terminalFromExit(
  code: number | null | undefined,
  signal: string | null | undefined,
): DispatchTerminal {
  if (signal) return { kind: "signal", signal };
  if (typeof code === "number" && Number.isInteger(code) && code >= 0) {
    return { kind: "status", code };
  }
  return { kind: "none" };
}

/** The only exit code an operator may read as a real process status. */
export function realExitCode(
  result: Pick<DispatchResult, "started" | "terminal" | "exitCode" | "cause" | "killCause">,
): number | null {
  if (
    result.started === false ||
    result.cause === "no-child-started" ||
    result.cause === "reattached-without-replay"
  )
    return null;
  if (result.terminal?.kind === "signal" || result.terminal?.kind === "none") return null;
  if (result.terminal?.kind === "status") return result.terminal.code;
  // A kill status without a recorded terminal is a synthetic legacy value,
  // not a process status. In particular the old aborted arm's 137 must not leak.
  if (result.killCause !== undefined && result.terminal === undefined) return null;
  return typeof result.exitCode === "number" &&
    Number.isInteger(result.exitCode) &&
    result.exitCode >= 0
    ? result.exitCode
    : null;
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
  if (lower.includes("jobs already in flight") || lower.includes("job table"))
    return "job-table-full";
  if (lower.includes("preflight") || lower.includes("pre-flight")) return "preflight-failure";
  if (aborted || /\babort(?:ed|ing)?\b|\bcancell?ed\b/.test(lower)) return "aborted-before-start";
  return "spawn-refused";
}

/** Whether an error is recognisably a pre-process refusal, rather than an arbitrary job failure. */
export function isNoChildFailure(error: unknown): boolean {
  if (isDispatchStartedFailure(error)) return false;
  const message = error instanceof Error ? error.message : String(error);
  return /spawn\s+(?:failed|refused|enoent)|\bENOENT\b|child-guards|guard companion|pre-?flight|forbid_live_spawn|live spawn|host-wide spawn|slot wait|jobs already in flight|job table|unknown role|prompt file|stdio|reporter.*missing|aborted before start/i.test(
    message,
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

/**
 * Derive the cause from observable state, never from `ok` or elapsed time.
 * Re-attach and provider causes are retained for rebuilders; inconsistent
 * negative statuses are not allowed to masquerade as a real process exit.
 */
export function dispatchCause(result: DispatchOutcomeFacts): DispatchCause | undefined {
  const invalidNegative = typeof result.exitCode === "number" && result.exitCode < 0;
  // Output is not an empty outcome, even on a synthetic aggregate result.
  if (!isEmptyDispatchResult(result)) return "output";
  if (result.cause === "reattached-without-replay") return result.cause;
  if (result.started === false || (invalidNegative && result.started !== true))
    return "no-child-started";
  // The old already-aborted reply had no child but carried killCause=abort and
  // a synthetic 137. Keep the kill fact for retry readers, not the status.
  if (result.killCause === "abort" && result.started !== true) return "no-child-started";
  if (result.killCause !== undefined) return "killed-at-bound";
  // A durable row does not carry the provider message, so its explicit cause
  // is the remaining evidence. A live result normally gets here via errorStop.
  if (result.cause === "provider-error" || result.errorStop) return "provider-error";
  if (result.terminal?.kind === "signal") return "child-killed-by-signal";
  if (result.terminal?.kind === "status" && result.terminal.code !== 0)
    return "child-exited-with-status";
  if (result.started === true) return "ran-without-output";
  if (invalidNegative) return "ran-without-output";
  if (result.terminal?.kind === "status") return "ran-without-output";
  if (result.terminal?.kind === "none") return "ran-without-output";
  if (typeof result.exitCode === "number" && result.exitCode >= 0)
    return result.exitCode === 0 ? "ran-without-output" : "child-exited-with-status";
  // An entirely unrecorded legacy/synthetic shape is not evidence for any of
  // the closed causes. The durable row loader refuses it instead of inventing
  // a cause from null fields.
  return undefined;
}

function unrecordedNoChild(result: DispatchOutcomeFacts): boolean {
  return (
    isEmptyDispatchResult(result) &&
    result.exitCode === null &&
    result.started === undefined &&
    result.terminal === undefined &&
    result.cause === undefined &&
    result.killCause === undefined &&
    result.errorStop === undefined
  );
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

/**
 * Fail closed at an operator boundary without inventing facts for the durable loader.
 * Clone property descriptors rather than spreading: an unrelated hostile usage
 * getter must remain lazy until the job's existing settle error handling reads it.
 */
export function withDispatchCauseFallback(result: DispatchResult): DispatchResult {
  const cause = dispatchCause(result);
  if (cause !== undefined) {
    if (
      result.cause === cause &&
      (cause !== "no-child-started" ||
        (result.started === false && result.terminal?.kind === "none" && result.exitCode === null))
    )
      return result;
    const next = editableResult(result);
    next.cause = cause;
    if (cause === "no-child-started" && result.started !== true) {
      next.ok = false;
      next.started = false;
      next.terminal = { kind: "none" };
      next.exitCode = null;
      next.causeReason =
        result.causeReason ??
        (result.killCause === "abort" ? "aborted-before-start" : "spawn-refused");
    }
    if (cause === "reattached-without-replay") {
      next.terminal = { kind: "none" };
      next.exitCode = null;
    }
    if (cause === "killed-at-bound" && result.terminal === undefined) next.exitCode = null;
    if (typeof next.exitCode === "number" && next.exitCode < 0) next.exitCode = null;
    return next;
  }
  if (!unrecordedNoChild(result)) return result;
  const next = editableResult(result);
  next.ok = false;
  next.started = false;
  next.terminal = { kind: "none" };
  next.exitCode = null;
  next.cause = "no-child-started";
  next.causeReason = "spawn-refused";
  next.causeDetail = "spawn outcome was not recorded";
  return next;
}

function operatorCause(result: DispatchOutcomeFacts): DispatchCause | undefined {
  return dispatchCause(result) ?? (unrecordedNoChild(result) ? "no-child-started" : undefined);
}

function reasonText(reason: DispatchNoChildReason | undefined): string {
  return (reason ?? "spawn-refused").replaceAll("-", " ");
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
    case "killed-at-bound":
      return `child killed at its bound${result.killCause ? ` (${result.killCause})` : ""} and printed nothing`;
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
  const invalidNegative = typeof result.exitCode === "number" && result.exitCode < 0;
  if (
    isEmptyDispatchResult(result) ||
    invalidNegative ||
    result.started === false ||
    (isDispatchCause(result.cause) && result.cause !== "output")
  )
    return dispatchCauseText(result);
  return "process ended without a real exit status";
}

/** Body text for an empty result, retaining the established placeholder for a clean silent run. */
export function dispatchEmptyBody(result: DispatchOutcomeFacts): string {
  if (!isEmptyDispatchResult(result)) return result.text?.trim() ?? "";
  const cause = operatorCause(result);
  if (cause === undefined) return NO_OUTPUT_PLACEHOLDER;
  const sentence = dispatchCauseText(result);
  return cause === "ran-without-output" ? `${NO_OUTPUT_PLACEHOLDER} — ${sentence}` : sentence;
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
): DispatchResult {
  const reattached = result.cause === "reattached-without-replay";
  const nextTerminal = !started || reattached ? { kind: "none" as const } : terminal;
  const exitCode =
    started && nextTerminal.kind === "status" && !reattached ? nextTerminal.code : null;
  const next: DispatchResult = {
    ...result,
    ok: started ? result.ok : false,
    started,
    terminal: nextTerminal,
    exitCode,
  };
  // The spawn boundary re-derives after kill/provider attribution; an earlier
  // collapse must not pin a provider cause over a later self-kill. A re-attach
  // is the one builder-owned cause that has no process terminal to re-derive.
  next.cause = reattached
    ? "reattached-without-replay"
    : dispatchCause({ ...next, cause: undefined });
  if (next.cause === "no-child-started" && next.causeReason === undefined)
    next.causeReason = "spawn-refused";
  if (next.cause !== "no-child-started") {
    next.causeReason = undefined;
    next.causeDetail = undefined;
  }
  return next;
}
