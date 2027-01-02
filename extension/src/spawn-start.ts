/** The public spawn entry and its pre-process refusal boundary. */
import type { ChildProcess } from "node:child_process";
import {
  dispatchCauseText,
  markDispatchStarted,
  noChildStartedFailure,
  noChildStartedResult,
} from "./dispatch-empty-cause.ts";
import { withHostSpawnSlot } from "./host-spawn-slots.ts";
import type { SpawnOptions } from "./pi-event-shapes.ts";
import { emptyRunningState } from "./progress.ts";
import { killProcessTree, registerChild } from "./spawn-kill.ts";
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

/** Record the process evidence and group policy before any later setup can throw. */
export function recordSpawnChild(
  state: SpawnStartState,
  child: ChildProcess,
  processGroup: boolean,
): boolean {
  state.child = child;
  // The pid is the discriminator from the spawn call onward. Record it before
  // any later setup can throw, so a post-spawn setup failure is not mislabeled
  // as a refusal to start.
  state.started = typeof child.pid === "number" && Number.isInteger(child.pid) && child.pid > 0;
  const childLeadsGroup = state.started && processGroup;
  registerChild(child, childLeadsGroup);
  return childLeadsGroup;
}

/**
 * #1528 — the per-process cap first, then the host-wide one (host-spawn-slots.ts).
 * #1975 — the reviewer isolation choke point: `runWithReviewerTree` relocates
 * a reviewer child's cwd and releases the tree in its own finally. #2019 — the
 * operator-config guard is innermost, inside BOTH holds: a snapshot taken
 * before a queue wait would blame this child for the other's write.
 *
 * Run the spawn wrappers and annotate only recognised pre-process refusals.
 */
export async function runSpawnSpecialist(
  spec: DispatchSpec,
  opts: SpawnOptions,
  inner: SpawnInner,
): Promise<DispatchResult> {
  const startState: SpawnStartState = { started: false };
  const startedAt = Date.now();
  try {
    return await runWithReviewerTree(spec, (s) =>
      withSpawnSlot(() => withHostSpawnSlot(() => inner(s, opts, startState), opts.signal)),
    );
  } catch (err) {
    if (startState.child !== undefined && startState.started) {
      try {
        killProcessTree(startState.child);
      } catch {
        // The child may already have exited or be a test double.
      }
      const ms = Date.now() - startedAt;
      const refusal = noChildStartedResult(spec.role, err, ms, opts.signal?.aborted === true);
      const result: DispatchResult = {
        role: spec.role,
        ok: false,
        text: "",
        toolUses: [],
        ms,
        exitCode: null,
        started: true,
        terminal: { kind: "none" },
        cause: refusal.killCause === undefined ? "ran-without-output" : "killed-at-bound",
        ...(refusal.causeDetail === undefined ? {} : { causeDetail: refusal.causeDetail }),
        ...(refusal.killCause === undefined ? {} : { killCause: refusal.killCause }),
      };
      throw markDispatchStarted(err, result);
    }
    // No pid was recorded, so every rejection on this path happened before
    // a child existed. Keep the rejection contract, but attach the closed
    // cause even when the error text is not one of our known refusal strings.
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
    // Keep the established rejection contract: callers route fallbacks from
    // catches, while the attached result makes the refusal readable there.
    throw noChildStartedFailure(spec.role, err, result.ms, opts.signal?.aborted === true);
  }
}
