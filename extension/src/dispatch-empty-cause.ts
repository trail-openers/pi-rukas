/**
 * The closed vocabulary for a dispatch that ended without an answer.
 *
 * A process exit code is not a cause by itself: a failed spawn, a signal and
 * a clean child with no reply all need different operator action. The spawn
 * records `started` and `terminal` once, at the process boundary; this module
 * turns those facts (and the existing kill/provider facts) into one cause and
 * one bounded sentence. Only a recorded pid can say that a child ran; the
 * fast legacy threshold is compatibility for old synthetic rows, not a
 * process discriminator.
 */
import {
  attachDispatchResult,
  dispatchResultForError,
  isDispatchStartedFailure,
} from "./dispatch-error-cause.ts";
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

/** The outcome facts readers need; legacy callers may omit unrelated result fields. */
export type DispatchOutcomeFacts = Pick<DispatchResult, "exitCode"> & Partial<DispatchResult>;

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
  // A numeric exit is not evidence of a pid. Only the spawn boundary's
  // `started` fact can authorize publishing a process status.
  if (
    result.started !== true ||
    result.cause === "no-child-started" ||
    result.cause === "reattached-without-replay"
  )
    return null;
  if (result.terminal?.kind === "signal" || result.terminal?.kind === "none") return null;
  if (result.terminal?.kind === "status") {
    const code = result.terminal.code;
    return Number.isInteger(code) && code >= 0 ? code : null;
  }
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

/** Fast legacy empties have no pid evidence; slower synthetic rows keep their established reading. */
export const LEGACY_FAST_EMPTY_MS = 50;

export function isFastPidLessEmpty(result: DispatchOutcomeFacts): boolean {
  return (
    isEmptyDispatchResult(result) &&
    result.started !== true &&
    typeof result.ms === "number" &&
    Number.isFinite(result.ms) &&
    result.ms >= 0 &&
    result.ms < LEGACY_FAST_EMPTY_MS &&
    (typeof result.exitCode === "number" ||
      result.terminal !== undefined ||
      result.killCause !== undefined ||
      result.errorStop !== undefined ||
      result.cause !== undefined)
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
  if (dispatchResultForError(error)?.cause === "no-child-started") return true;
  const message = error instanceof Error ? error.message : String(error);
  const spawnRefusal =
    /spawn\s+(?:failed|refused|enoent|exploded|error)|\bENOENT\b/i.test(message) ||
    /spawn\s+[A-Z][A-Z0-9_]+\b/.test(message);
  return (
    spawnRefusal ||
    /child-guards|guard companion|pre-?flight|forbid_live_spawn|live spawn|host-wide spawn|slot wait|jobs already in flight|job table|unknown role|prompt file|stdio|reporter.*missing|aborted before start/i.test(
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
 * Derive the cause from observable state, never from `ok`. Re-attach and
 * provider causes are retained for rebuilders; inconsistent negative statuses
 * are not allowed to masquerade as a real process exit. The narrow fast-legacy
 * branch exists only for old synthetic rows without a recorded pid.
 */
export function dispatchCause(result: DispatchOutcomeFacts): DispatchCause | undefined {
  // Output is not an empty outcome, even on a synthetic aggregate result.
  if (!isEmptyDispatchResult(result)) return "output";
  if (result.cause === "reattached-without-replay") return result.cause;
  if (result.cause === "no-child-started" || result.started === false) return "no-child-started";
  // An existing harness kill proves the child existed even on a legacy row
  // without pid fields, except an already-aborted pre-spawn arm. Keep a slow
  // child-bound row's taxonomy too; the fast synthetic shape is handled below.
  if (
    result.started === undefined &&
    result.terminal === undefined &&
    (result.cause === undefined || result.cause === "killed-at-bound") &&
    result.killCause !== undefined &&
    result.killCause !== "abort" &&
    (result.killCause !== "child-bound" || !isFastPidLessEmpty(result))
  )
    return "killed-at-bound";
  if (isFastPidLessEmpty(result)) return "no-child-started";
  if (result.started !== true) {
    // Explicit terminal/kill facts without a pid cannot prove a child ran.
    if (result.terminal !== undefined || result.killCause !== undefined) return "no-child-started";
    // Preserve the established provider reading for older synthetic rows.
    if (result.cause === "provider-error" || result.errorStop) return "provider-error";
    // Only the fast legacy shape is reclassified above; slower numeric rows
    // retain their existing classification without changing caller routing.
    if (
      typeof result.exitCode === "number" &&
      Number.isInteger(result.exitCode) &&
      result.exitCode >= 0
    )
      return result.exitCode === 0 ? "ran-without-output" : "child-exited-with-status";
    if (result.cause !== undefined || typeof result.exitCode === "number")
      return "no-child-started";
    // A wholly unrecorded shape remains unknown here; the operator boundary
    // below gives it the closed no-child cause without inventing a process.
    return undefined;
  }
  if (result.killCause !== undefined) return "killed-at-bound";
  // A durable row does not carry the provider message, so its explicit cause
  // is the remaining evidence. A live result normally gets here via errorStop.
  if (result.cause === "provider-error" || result.errorStop) return "provider-error";
  if (result.terminal?.kind === "signal" && isDispatchTerminal(result.terminal))
    return "child-killed-by-signal";
  if (result.terminal?.kind === "status" && isDispatchTerminal(result.terminal))
    return result.terminal.code !== 0 ? "child-exited-with-status" : "ran-without-output";
  // An explicit started fact is pid evidence; a numeric status beside it may
  // still be used by legacy callers. Without that fact the branch above
  // refuses to infer either a child or a terminal status.
  if (
    result.terminal === undefined &&
    typeof result.exitCode === "number" &&
    Number.isInteger(result.exitCode) &&
    result.exitCode >= 0
  )
    return result.exitCode === 0 ? "ran-without-output" : "child-exited-with-status";
  return "ran-without-output";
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
    const terminalValid = result.terminal === undefined || isDispatchTerminal(result.terminal);
    const exitConsistent =
      realExitCode(result) === (typeof result.exitCode === "number" ? result.exitCode : null);
    if (
      result.cause === cause &&
      terminalValid &&
      exitConsistent &&
      (cause !== "no-child-started" ||
        (result.started === false && result.terminal?.kind === "none" && result.exitCode === null))
    )
      return result;
    const next = editableResult(result);
    next.cause = cause;
    if (cause === "no-child-started") {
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
    if (result.terminal !== undefined && !isDispatchTerminal(result.terminal)) {
      next.terminal = { kind: "none" };
      next.exitCode = null;
    }
    if (cause === "killed-at-bound" && result.terminal === undefined) next.exitCode = null;
    if (next.terminal?.kind === "status") next.exitCode = next.terminal.code;
    else if (next.terminal !== undefined) next.exitCode = null;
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
