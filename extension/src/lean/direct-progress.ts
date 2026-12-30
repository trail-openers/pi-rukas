/**
 * lean/direct-progress — durable visibility for every child dispatched by a direct step.
 *
 * The engine persists a step only at its boundaries today. This wrapper sits at the dispatch seam,
 * so the same record is updated at dispatch start, each child turn, spawn-handle arrival and child
 * end. It also handles the attempts mode, where several children are live at once: the newest live
 * child is shown until the last one ends, then `noChildSince` records the childless interval.
 */
import { startTimeOfPid } from "../process-liveness.ts";
import type { RunningState } from "../progress.ts";
import type { BuildDispatch } from "./build-types.ts";
import type { HandlerCtx } from "./engine.ts";
import type { ChildProgressRecord } from "./progress-record.ts";

type DispatchOptions = Parameters<BuildDispatch>[1];

/** Wrap one direct dispatcher without changing its result or budget behaviour. */
export function wrapDirectDispatch(ctx: HandlerCtx, dispatch: BuildDispatch): BuildDispatch {
  let nextAttempt = 0;
  const active = new Map<number, ChildProgressRecord>();
  const suffix = Number(ctx.stepKey?.split(":").pop());
  const stepAttempt = Number.isSafeInteger(suffix) && suffix >= 0 ? suffix : undefined;

  const publish = (child: ChildProgressRecord, noChildSince?: number): void => {
    ctx.noteProgress?.({ child, noChildSince });
  };

  return async (spec, opts) => {
    const attempt = ++nextAttempt;
    const startedAt = ctx.now();
    const initial: ChildProgressRecord = {
      role: spec.role,
      startedAt,
      lastActivityAt: startedAt,
      attempt,
      ...(stepAttempt === undefined ? {} : { stepAttempt }),
      alive: true,
    };
    active.set(attempt, initial);
    publish(initial);

    const update = (changes: Partial<ChildProgressRecord>, done = false): void => {
      const current = active.get(attempt);
      if (current === undefined) return;
      const next = { ...current, ...changes };
      if (done) active.delete(attempt);
      else active.set(attempt, next);
      const live = [...active.values()].sort((a, b) => b.attempt - a.attempt)[0];
      if (live !== undefined) publish(live);
      else publish({ ...next, alive: false }, ctx.now());
    };

    const onProgress = (state: RunningState): void => {
      const at = ctx.now();
      try {
        opts.onProgress?.(state);
      } finally {
        update({ lastActivityAt: at, alive: !state.done }, state.done);
      }
    };
    const onStdin: NonNullable<DispatchOptions["onStdin"]> = (stdin, child) => {
      try {
        opts.onStdin?.(stdin, child);
      } finally {
        if (typeof child.pid === "number" && child.pid > 0)
          update({ pid: child.pid, startTime: startTimeOfPid(child.pid) });
      }
    };

    try {
      const result = await dispatch(spec, { ...opts, onProgress, onStdin });
      update({}, true);
      return result;
    } catch (err) {
      update({}, true);
      throw err;
    }
  };
}
