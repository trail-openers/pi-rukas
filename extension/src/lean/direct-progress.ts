/**
 * lean/direct-progress — durable visibility for every child dispatched by a direct step.
 *
 * The engine persists a step only at its boundaries today. This module sits at the dispatch seam,
 * so the same record is updated at dispatch start, each child turn, spawn-handle arrival and child
 * end. A dispatch starts as pending: a queued spawn is not a live child. The session also covers
 * the ticket reviewers, which have their own spawn paths, and keeps one attempt sequence across
 * all of them. Handles are invalidated when the step is cut, so a late callback cannot save an
 * old step over a terminal run.
 */
import type { ChildProcess } from "node:child_process";
import type { SpawnOptions } from "../pi-event-shapes.ts";
import { selfIdentity, startTimeOfPid } from "../process-liveness.ts";
import type { RunningState } from "../progress.ts";
import { killProcessTree } from "../spawn-kill.ts";
import { spawnSpecialist } from "../spawn.ts";
import type { DispatchResult, DispatchSpec } from "../types.ts";
import type { BuildDispatch } from "./build-types.ts";
import type { HandlerCtx } from "./engine.ts";
import type { ChildProgressRecord } from "./progress-record.ts";

type DispatchOptions = Parameters<BuildDispatch>[1];
export interface DirectChildIdentity {
  role: string;
  tag?: string;
  runId?: string;
}

/** The callbacks one spawn needs from the durable progress session. */
export interface DirectChildProgress {
  readonly signal: AbortSignal;
  spawn(child: ChildProcess): void;
  progress(state: RunningState): void;
  finish(at?: number): void;
}

/** A reviewer dispatch path can start a child without going through `BuildDispatch`. */
export interface DirectProgressObserver {
  start(identity: DirectChildIdentity, signal?: AbortSignal): DirectChildProgress;
}

export interface DirectProgressSession extends DirectProgressObserver {
  wrap(dispatch: BuildDispatch): BuildDispatch;
  close(): void;
}

interface Entry {
  child: ChildProgressRecord;
  done: boolean;
  /** Whether spawn or the first observed turn established the child's start time. */
  started: boolean;
  process?: ChildProcess;
  controller: AbortController;
  cleanup: () => void;
}

const inertChild = (): DirectChildProgress => {
  const controller = new AbortController();
  controller.abort();
  return {
    signal: controller.signal,
    spawn: () => undefined,
    progress: () => undefined,
    finish: () => undefined,
  };
};

/** Create one progress session for a direct step, including its ticket-review children. */
export function createDirectProgress(ctx: HandlerCtx): DirectProgressSession {
  const priorAttempt = ctx.run.steps.find((s) => s.key === ctx.stepKey)?.progress?.child?.attempt;
  let nextAttempt = priorAttempt ?? 0;
  const entries = new Map<number, Entry>();
  const suffix = Number(ctx.stepKey?.split(":").pop());
  const stepAttempt = Number.isSafeInteger(suffix) && suffix >= 0 ? suffix : undefined;
  let closed = false;

  const publish = (child: ChildProgressRecord, noChildSince?: number): void => {
    if (closed) return;
    // Explicitly clear the old childless timestamp while a child is live.
    ctx.noteProgress?.({ child, noChildSince });
  };
  const newest = (liveOnly: boolean): Entry | undefined =>
    [...entries.values()]
      .filter((entry) => !liveOnly || (!entry.done && entry.child.alive))
      .sort((a, b) => b.child.attempt - a.child.attempt)[0];
  const publishState = (at: number): void => {
    const live = newest(true);
    if (live !== undefined) {
      publish(live.child);
      return;
    }
    const latest = newest(false);
    if (latest !== undefined) publish({ ...latest.child, alive: false }, at);
  };

  const close = (): void => {
    if (closed) return;
    closed = true;
    for (const entry of entries.values()) {
      entry.cleanup();
      if (entry.done) continue;
      entry.controller.abort();
      const child = entry.process;
      if (child?.exitCode === null && child.signalCode === null) killProcessTree(child);
    }
    entries.clear();
  };
  ctx.registerProgressClose?.(close);

  const start = (
    identity: DirectChildIdentity,
    parentSignal?: AbortSignal,
  ): DirectChildProgress => {
    if (closed) return inertChild();
    const attempt = ++nextAttempt;
    const at = ctx.now();
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    if (parentSignal?.aborted) abort();
    else parentSignal?.addEventListener("abort", abort, { once: true });
    const entry: Entry = {
      child: {
        role: identity.role,
        startedAt: at,
        lastActivityAt: at,
        attempt,
        ...(stepAttempt === undefined ? {} : { stepAttempt }),
        // A queued dispatch has no process yet. It becomes live only at spawn or real progress.
        alive: false,
      },
      done: false,
      started: false,
      controller,
      cleanup: () => parentSignal?.removeEventListener("abort", abort),
    };
    entries.set(attempt, entry);
    publishState(at);
    let finished = false;

    const finish = (at?: number): void => {
      if (finished) return;
      finished = true;
      entry.done = true;
      entry.cleanup();
      entry.child = { ...entry.child, alive: false };
      publishState(at ?? ctx.now());
    };

    return {
      signal: controller.signal,
      spawn(childProcess): void {
        if (finished || closed || entry.done) return;
        const spawnedAt = ctx.now();
        if (!entry.started) {
          entry.child = { ...entry.child, startedAt: spawnedAt };
          entry.started = true;
        }
        const pid =
          typeof childProcess.pid === "number" && childProcess.pid > 0
            ? childProcess.pid
            : undefined;
        entry.process = childProcess;
        const identityNow = selfIdentity();
        entry.child = {
          ...entry.child,
          lastActivityAt: spawnedAt,
          alive: true,
          ...(pid === undefined
            ? {}
            : {
                pid,
                startTime: startTimeOfPid(pid),
                host: identityNow.host,
                pidns: identityNow.pidns,
              }),
        };
        publishState(spawnedAt);
      },
      progress(state): void {
        if (finished || closed || entry.done) return;
        const at = ctx.now();
        if (state.done) {
          entry.child = { ...entry.child, lastActivityAt: at, alive: false };
          finish(at);
          return;
        }
        if (!entry.started) {
          // A stub or another spawn path may not expose onStdin. First real progress is the
          // earliest defensible start time when no spawn handle was supplied.
          entry.child = { ...entry.child, startedAt: at };
          entry.started = true;
        }
        entry.child = { ...entry.child, lastActivityAt: at, alive: true };
        publishState(at);
      },
      finish,
    };
  };

  const wrap =
    (dispatch: BuildDispatch): BuildDispatch =>
    async (spec, opts) => {
      const child = start(spec, opts.signal);
      const onProgress = (state: RunningState): void => {
        try {
          opts.onProgress?.(state);
        } finally {
          child.progress(state);
        }
      };
      const onStdin: NonNullable<DispatchOptions["onStdin"]> = (stdin, childProcess) => {
        try {
          opts.onStdin?.(stdin, childProcess);
        } finally {
          child.spawn(childProcess);
        }
      };
      try {
        return await dispatch(spec, { ...opts, signal: child.signal, onProgress, onStdin });
      } finally {
        child.finish();
      }
    };

  return { start, wrap, close };
}

/** Wrap one direct dispatcher without changing its result or budget behaviour. */
export function wrapDirectDispatch(ctx: HandlerCtx, dispatch: BuildDispatch): BuildDispatch {
  return createDirectProgress(ctx).wrap(dispatch);
}

/** Spawn one reviewer child through the same durable progress handles as `BuildDispatch`. */
export async function spawnWithDirectProgress(
  o: { observer?: DirectProgressObserver; identity: DirectChildIdentity },
  spec: DispatchSpec,
  opts: SpawnOptions,
): Promise<DispatchResult> {
  const child = o.observer?.start(o.identity, opts.signal);
  const onProgress = opts.onProgress;
  const onStdin = opts.onStdin;
  try {
    return await spawnSpecialist(spec, {
      ...opts,
      signal: child?.signal ?? opts.signal,
      onProgress: (state) => {
        try {
          onProgress?.(state);
        } finally {
          child?.progress(state);
        }
      },
      onStdin: (stdin, childProcess) => {
        try {
          onStdin?.(stdin, childProcess);
        } finally {
          child?.spawn(childProcess);
        }
      },
    });
  } finally {
    child?.finish();
  }
}
