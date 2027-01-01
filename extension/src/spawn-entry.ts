/** The public spawn chain: reviewer tree, process caps, host slots and operator guards. */
import { dispatchCauseDetail, withDispatchSpawnCause } from "./dispatch-empty-cause.ts";
import { withHostSpawnSlot } from "./host-spawn-slots.ts";
import type { SpawnOptions } from "./pi-event-shapes.ts";
import { emptyRunningState } from "./progress.ts";
import { withOperatorConfigGuard } from "./spawn-operator-config.ts";
import { runWithReviewerTree } from "./spawn-reviewer-isolation.ts";
import { withSpawnSlot } from "./spawn-semaphore.ts";
import type { DispatchResult, DispatchSpec } from "./types.ts";

export type SpawnInner = (
  spec: DispatchSpec,
  opts: SpawnOptions,
  onChildStarted: () => void,
) => Promise<DispatchResult>;

/** Run the single spawn chain and attach a cause only when no child was started. */
export function spawnSpecialistEntry(
  spec: DispatchSpec,
  opts: SpawnOptions,
  inner: SpawnInner,
): Promise<DispatchResult> {
  return withDispatchSpawnCause(spec.role, (onChildStarted) =>
    runWithReviewerTree(spec, (s) =>
      withSpawnSlot(() =>
        withHostSpawnSlot(
          () => withOperatorConfigGuard(s.role, () => inner(s, opts, onChildStarted)),
          opts.signal,
        ),
      ),
    ),
  );
}

/** Publish the terminal cause when a refusal never reached the inner progress emit. */
export function emitNoChildProgress(
  spec: DispatchSpec,
  opts: SpawnOptions,
  result: DispatchResult,
): void {
  if (result.started !== false || result.cause === undefined) return;
  const state = emptyRunningState(spec.role, opts.tag);
  state.done = true;
  state.ok = result.ok;
  state.elapsedMs = result.ms;
  state.cause = result.cause;
  if (result.previousCause !== undefined) state.previousCause = result.previousCause;
  const detail = dispatchCauseDetail(result);
  if (detail !== undefined) state.causeDetail = detail;
  opts.onProgress?.({ ...state, usage: { ...state.usage } });
}
