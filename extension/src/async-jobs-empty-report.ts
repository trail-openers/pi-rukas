/** Shared rendering for a dispatch result that produced no output. */
import {
  DISPATCH_EMPTY_CAUSE,
  classifyDispatchEmptyCause,
  dispatchCauseText,
} from "./dispatch-empty-cause.ts";
import type { DispatchResult } from "./types.ts";

export function emptyDispatchStatus(result: DispatchResult): string | undefined {
  const cause = dispatchCauseText(result);
  return cause === undefined ? undefined : `FAILED (${cause})`;
}

/** Keep the historical placeholder for a silent child, but never for a refusal. */
export function emptyDispatchBody(result: DispatchResult, fallback: string): string {
  const cause = classifyDispatchEmptyCause(result);
  if (cause === undefined) return fallback;
  const text = dispatchCauseText(result) ?? "dispatch produced no output";
  if (cause === DISPATCH_EMPTY_CAUSE.RAN_WITHOUT_OUTPUT) return `${fallback} — ${text}`;
  return fallback === "(no output)" || fallback.includes("thinking content only")
    ? text
    : `${text}\n${fallback}`;
}
