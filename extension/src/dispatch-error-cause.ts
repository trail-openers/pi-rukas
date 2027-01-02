/** Structured dispatch facts attached to rejected errors without changing rejection semantics. */
import type { DispatchResult } from "./types.ts";

const startedFailures = new WeakSet<object>();
const refusalResults = new WeakMap<object, DispatchResult>();
const startedResults = new WeakMap<object, DispatchResult>();

/** Mark an error raised after a pid was recorded, before it crosses a job boundary. */
export function markDispatchStarted(error: unknown, result?: DispatchResult): unknown {
  if (typeof error === "object" && error !== null) {
    startedFailures.add(error);
    if (result !== undefined) startedResults.set(error, result);
    return error;
  }
  const wrapped = new Error(String(error));
  startedFailures.add(wrapped);
  if (result !== undefined) startedResults.set(wrapped, result);
  return wrapped;
}

/** Whether a rejection is known to have happened after a child was started. */
export function isDispatchStartedFailure(error: unknown): boolean {
  return typeof error === "object" && error !== null && startedFailures.has(error);
}

/** The structured refusal attached to a rejected error, if one was recorded. */
export function dispatchResultForError(error: unknown): DispatchResult | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  return refusalResults.get(error) ?? startedResults.get(error);
}

/** Attach a result to an Error object, or wrap a primitive rejection with the same metadata. */
export function attachDispatchResult(error: unknown, result: DispatchResult): unknown {
  if (typeof error === "object" && error !== null) {
    refusalResults.set(error, result);
    return error;
  }
  const wrapped = new Error(String(error));
  refusalResults.set(wrapped, result);
  return wrapped;
}
