/** The public spawn chain: reviewer tree, process caps, host slots and operator guards. */
import type { ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import { dispatchCauseDetail, withDispatchSpawnCause } from "./dispatch-empty-cause.ts";
import { withHostSpawnSlot } from "./host-spawn-slots.ts";
import type { SpawnOptions } from "./pi-event-shapes.ts";
import { emptyRunningState } from "./progress.ts";
import { runWithReviewerTree } from "./spawn-reviewer-isolation.ts";
import { withSpawnSlot } from "./spawn-semaphore.ts";
import type { DispatchResult, DispatchSpec } from "./types.ts";

export type SpawnInner = (
  spec: DispatchSpec,
  opts: SpawnOptions,
  onChildStarted: () => void,
) => Promise<DispatchResult>;

/** Node can return a pid-less ChildProcess and report ENOENT asynchronously. */
export async function refuseMissingPid(
  child: ChildProcess,
  tmpDir: string,
  broker: { stop(): void } | undefined,
  permissions: { stopForgeBroker(): void },
): Promise<never> {
  // Attach the listener before the first await so the asynchronous spawn error
  // cannot become an uncaught exception. No process was started.
  child.on("error", () => undefined);
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  try {
    broker?.stop();
  } catch {
    // Cleanup is best-effort, as it is on the normal exit path.
  }
  try {
    permissions.stopForgeBroker();
  } catch {
    // Cleanup is best-effort, as it is on the normal exit path.
  }
  throw new Error("spawn returned without a pid");
}

/** Run the single spawn chain and attach a cause only when no child was started. */
export function spawnSpecialistEntry(
  spec: DispatchSpec,
  opts: SpawnOptions,
  inner: SpawnInner,
): Promise<DispatchResult> {
  return withDispatchSpawnCause(spec.role, (onChildStarted) =>
    runWithReviewerTree(spec, (s) =>
      withSpawnSlot(() => withHostSpawnSlot(() => inner(s, opts, onChildStarted), opts.signal)),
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
