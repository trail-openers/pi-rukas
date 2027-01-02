/** Pre-spawn refusal reasons and their closed, operator-readable result. */
import {
  attachDispatchResult,
  dispatchResultForError,
  isDispatchStartedFailure,
} from "./dispatch-error-cause.ts";
import type { DispatchNoChildReason, DispatchResult } from "./types.ts";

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

export function isDispatchNoChildReason(value: unknown): value is DispatchNoChildReason {
  return (
    typeof value === "string" && (DISPATCH_NO_CHILD_REASONS as readonly string[]).includes(value)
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
