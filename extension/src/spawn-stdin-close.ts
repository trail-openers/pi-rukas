/**
 * spawn-stdin-close — one place that says "the PARENT ordered this stdin closed".
 *
 * The RPC pipe to a child has two halves and only one of them is written to.
 * Closing OUR half — `endStdin`, the done-detection every dispatch runs on the
 * first `agent_end` — emits `finish` and `close` on the writable side and never
 * `end`, while the loss of a driver is the other direction: the writer's EOF that
 * a parent's exit or a kill of the parent leaves on the pipe. A listener that sees
 * a `close` therefore cannot tell "Pi is shutting this child down politely" from
 * "nobody is driving this child any more", and the second reading is what
 * `child-parent-channel.ts` acts on with SIGTERM and then SIGKILL.
 *
 * This module is the difference. `endStdin` marks the child before ending it, and
 * the arm asks `closeExcuses` before it signals anything: a courtesy close is not
 * a lost driver, and a child Pi is still shutting down is never killed for it.
 *
 * The mark EXPIRES rather than persisting, because the arm is a listener that can
 * still be queued when the close lands and a boolean would excuse every later EOF
 * from a driver that really did die. The window is the parent-channel grace: long
 * enough to cover Pi's own shutdown, short enough that a child which survives it
 * and then loses its driver is still ended.
 */
import type { ChildProcess } from "node:child_process";
import { PARENT_CHANNEL_GRACE_MS } from "./child-parent-channel.ts";

/** Each child's most recent parent-ordered close, and how long it excuses the arm. */
const closes = new WeakMap<ChildProcess, { until: number }>();

/**
 * Mark that the PARENT ordered this child's stdin closed (spawn's `endStdin`).
 *
 * Call it immediately before `child.stdin.end()`, so a listener that runs on the
 * resulting `close` — which Node can deliver synchronously enough to beat any
 * later bookkeeping — already sees the mark.
 */
export function noteParentClose(child: ChildProcess, graceMs?: number): void {
  const grace =
    Number.isFinite(graceMs) && (graceMs as number) > 0
      ? (graceMs as number)
      : PARENT_CHANNEL_GRACE_MS;
  closes.set(child, { until: Date.now() + grace });
}

/**
 * Is a channel event on this child explained by a parent-ordered close still
 * inside its window? `false` for a child that was never marked, which is the
 * lost-driver case: nobody closed the pipe politely, so the arm is owed.
 */
export function closeExcuses(child: ChildProcess, now: number): boolean {
  const mark = closes.get(child);
  return mark !== undefined && now <= mark.until;
}

/** The expiry of a child's parent-ordered close window, if it was marked. */
export function closeMarkUntil(child: ChildProcess): number | undefined {
  return closes.get(child)?.until;
}

/**
 * The `endStdin` seam `createPromptCompletion` takes: mark the close as
 * parent-ordered, THEN end the child's stdin.
 *
 * The order is the whole of it. Node can deliver the `close` that `end()` causes
 * before any later bookkeeping runs, so a mark written after the call would
 * arrive too late for the listener that needs it — and the polite close would be
 * read as a lost driver, escalating a child Pi was still shutting down.
 */
export function parentEndStdin(child: ChildProcess): () => void {
  return () => {
    noteParentClose(child);
    try {
      child.stdin?.end();
    } catch {
      // A child already gone throws here; the completion caller swallows it too,
      // and the mark above is what the arm reads either way.
    }
  };
}
