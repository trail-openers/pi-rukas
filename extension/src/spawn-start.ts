/** The public spawn entry and its pre-process refusal boundary. */
import {
  dispatchCauseText,
  markDispatchStarted,
  noChildStartedResult,
} from "./dispatch-empty-cause.ts";
import { withHostSpawnSlot } from "./host-spawn-slots.ts";
import type { SpawnOptions } from "./pi-event-shapes.ts";
import { emptyRunningState } from "./progress.ts";
import { killProcessTree } from "./spawn-kill.ts";
import { withOperatorConfigGuard } from "./spawn-operator-config.ts";
import { runWithReviewerTree } from "./spawn-reviewer-isolation.ts";
import { withSpawnSlot } from "./spawn-semaphore.ts";
import type { DispatchResult, DispatchSpec } from "./types.ts";

export interface SpawnStartState {
  started: boolean;
  child?: import("node:child_process").ChildProcess;
}

export type SpawnInner = (
  spec: DispatchSpec,
  opts: SpawnOptions,
  state: SpawnStartState,
) => Promise<DispatchResult>;

/**
 * Spawn one specialist child, bounded by the global spawn semaphore.
 *
 * The cap wraps THIS function rather than `startJob` because
 * `lens-review.ts` and `adversarial.ts` call it directly and bypass the job
 * registry entirely — they are exactly the fanout that needs bounding.
 */
export async function runSpawnSpecialist(
  spec: DispatchSpec,
  opts: SpawnOptions,
  inner: SpawnInner,
): Promise<DispatchResult> {
  const startState: SpawnStartState = { started: false };
  const startedAt = Date.now();
  try {
    // #1528 — the per-process cap first, then the host-wide one (host-spawn-slots.ts).
    // #1975 — the reviewer isolation choke point: `runWithReviewerTree` relocates
    // a reviewer child's cwd and releases the tree in its own finally. #2019 — the
    // operator-config guard is innermost, inside BOTH holds: a snapshot taken
    // before a queue wait would blame this child for the other's write.
    return await runWithReviewerTree(spec, (s) =>
      withSpawnSlot(() =>
        withHostSpawnSlot(
          () => withOperatorConfigGuard(s.role, () => inner(s, opts, startState)),
          opts.signal,
        ),
      ),
    );
  } catch (err) {
    // Once a pid was recorded, a later failure is a real child failure and must
    // not be rewritten as a refusal to start. Everything before that point is
    // an empty dispatch with a named, structured cause.
    if (startState.child !== undefined) {
      try {
        killProcessTree(startState.child);
      } catch {
        // The child may already have exited or be a test double.
      }
    }
    if (startState.started) throw markDispatchStarted(err);
    const result = noChildStartedResult(
      spec.role,
      err,
      Date.now() - startedAt,
      opts.signal?.aborted === true,
    );
    const progress = emptyRunningState(spec.role, opts.tag);
    progress.done = true;
    progress.ok = false;
    progress.elapsedMs = result.ms;
    progress.cause = dispatchCauseText(result);
    try {
      opts.onProgress?.({ ...progress, usage: { ...progress.usage } });
    } catch {
      // Progress is an observer; a failed observer must not hide the refusal.
    }
    return result;
  }
}
