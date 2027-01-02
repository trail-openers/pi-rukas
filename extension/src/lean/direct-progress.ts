/** Durable progress for the children dispatched by one direct step. */
import type { ChildProcess } from "node:child_process";
import type { SpawnOptions } from "../pi-event-shapes.ts";
import { selfIdentity, startTimeOfPid } from "../process-liveness.ts";
import type { RunningState } from "../progress.ts";
import { spawnSpecialist } from "../spawn.ts";
import { traceWarn } from "../trace.ts";
import type { DispatchResult, DispatchSpec } from "../types.ts";
import type { BuildDispatch } from "./build-types.ts";
import type { HandlerCtx } from "./engine.ts";
import type { ChildProgressRecord } from "./progress-record.ts";

type DispatchOptions = Parameters<BuildDispatch>[1];

interface Entry {
  child: ChildProgressRecord;
  done: boolean;
  started: boolean;
  process?: ChildProcess;
  exitHandler?: () => void;
  errorHandler?: () => void;
  controller: AbortController;
  cleanup: () => void;
}

export interface DirectChildProgress {
  readonly signal: AbortSignal;
  spawn(child: ChildProcess): void;
  progress(state: RunningState): void;
  finish(at?: number): void;
}

export interface DirectChildIdentity {
  role: string;
  tag?: string;
  runId?: string;
}

export interface DirectProgressObserver {
  start(identity: DirectChildIdentity, signal?: AbortSignal): DirectChildProgress;
}

export interface DirectProgressSession extends DirectProgressObserver {
  wrap(dispatch: BuildDispatch): BuildDispatch;
  /** Invalidate this step's rows and stop its children without changing a dispatch's result. */
  close(): Promise<void>;
}

function terminate(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || typeof child.kill !== "function")
    return;
  try {
    child.kill("SIGTERM");
  } catch {
    // The dispatch's own exit path remains authoritative.
  }
}

const inertChild = (): DirectChildProgress => {
  const controller = new AbortController();
  controller.abort();
  return {
    signal: controller.signal,
    spawn: terminate,
    progress: () => undefined,
    finish: () => undefined,
  };
};

/** Wrap a direct dispatcher without changing its result or budget behaviour. */
export function createDirectProgress(ctx: HandlerCtx): DirectProgressSession {
  const prior = ctx.run.steps.find((step) => step.key === ctx.stepKey)?.progress;
  let nextAttempt = Math.max(
    prior?.child?.attempt ?? 0,
    prior?.liveChild?.attempt ?? 0,
    prior?.dispatches?.length ?? 0,
  );
  const suffix = Number(ctx.stepKey.split(":").at(-1));
  const stepAttempt = Number.isSafeInteger(suffix) && suffix >= 0 ? suffix : undefined;
  const entries = new Map<number, Entry>();
  const priorEndedAt =
    prior?.child?.alive === false
      ? prior.child.lastActivityAt
      : prior?.liveChild?.alive === false
        ? prior.liveChild.lastActivityAt
        : undefined;
  let childlessSince = prior?.noChildSince ?? priorEndedAt;
  let closed = false;
  let closePromise: Promise<void> | undefined;

  const liveEntries = (): Entry[] =>
    [...entries.values()]
      .filter((entry) => !entry.done && entry.child.alive === true)
      .sort((a, b) => b.child.attempt - a.child.attempt);

  const publishState = (at: number): void => {
    if (closed) return;
    try {
      const latest = [...entries.values()].sort((a, b) => b.child.attempt - a.child.attempt)[0];
      if (latest === undefined) {
        if (childlessSince === undefined) childlessSince = at;
        ctx.noteProgress?.({ noChildSince: childlessSince });
        return;
      }
      const live = liveEntries();
      const olderLive = live.find((entry) => entry.child.attempt !== latest.child.attempt);
      if (live.length > 0) childlessSince = undefined;
      else if (childlessSince === undefined) childlessSince = at;
      ctx.noteProgress?.({
        child: latest.child,
        liveChild: olderLive?.child,
        noChildSince: live.length === 0 ? childlessSince : undefined,
      });
    } catch (err) {
      // Progress is observational: a failed record write must not replace the dispatch result.
      traceWarn(`direct child progress: ${String(err)}`);
    }
  };

  const now = (): number => {
    try {
      return ctx.now();
    } catch (err) {
      traceWarn(`direct child progress clock: ${String(err)}`);
      return 0;
    }
  };

  const close = (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    if (closed) return Promise.resolve();
    let at: number | undefined;
    try {
      at = ctx.now();
    } catch (err) {
      traceWarn(`direct child progress cleanup: ${String(err)}`);
    }
    for (const entry of entries.values()) {
      const wasDone = entry.done;
      entry.done = true;
      try {
        entry.cleanup();
      } catch (err) {
        traceWarn(`direct child progress cleanup: ${String(err)}`);
      }
      entry.child = {
        ...entry.child,
        ...(at === undefined || wasDone ? {} : { lastActivityAt: at }),
        alive: false,
      };
    }
    try {
      publishState(at ?? 0);
    } catch (err) {
      traceWarn(`direct child progress cleanup: ${String(err)}`);
    }
    closed = true;
    for (const entry of entries.values()) {
      try {
        if (!entry.controller.signal.aborted) entry.controller.abort();
      } catch (err) {
        traceWarn(`direct child progress abort: ${String(err)}`);
      }
      if (entry.process !== undefined) terminate(entry.process);
    }
    entries.clear();
    closePromise = Promise.resolve();
    return closePromise;
  };

  const start = (
    identity: DirectChildIdentity,
    parentSignal?: AbortSignal,
  ): DirectChildProgress => {
    if (closed) return inertChild();
    const attempt = ++nextAttempt;
    const at = now();
    const controller = new AbortController();
    const entry: Entry = {
      child: {
        role: identity.role,
        startedAt: at,
        lastActivityAt: at,
        attempt,
        ...(stepAttempt === undefined ? {} : { stepAttempt: stepAttempt }),
        alive: false,
      },
      done: false,
      started: false,
      controller,
      cleanup: () => undefined,
    };
    entries.set(attempt, entry);
    const abort = (): void => {
      try {
        controller.abort();
      } catch (err) {
        traceWarn(`direct child progress abort: ${String(err)}`);
      }
      finish();
    };
    if (parentSignal?.aborted) abort();
    else parentSignal?.addEventListener("abort", abort, { once: true });
    entry.cleanup = () => {
      parentSignal?.removeEventListener("abort", abort);
      if (
        entry.process !== undefined &&
        typeof entry.process.off === "function" &&
        entry.exitHandler !== undefined
      )
        entry.process.off("exit", entry.exitHandler);
      if (
        entry.process !== undefined &&
        typeof entry.process.off === "function" &&
        entry.errorHandler !== undefined
      )
        entry.process.off("error", entry.errorHandler);
    };

    function finish(finishedAt?: number): void {
      if (entry.done || closed) return;
      entry.done = true;
      try {
        entry.cleanup();
      } catch (err) {
        traceWarn(`direct child progress cleanup: ${String(err)}`);
      }
      entry.child = { ...entry.child, alive: false };
      try {
        const at = finishedAt ?? now();
        entry.child = { ...entry.child, lastActivityAt: at };
        publishState(at);
      } catch (err) {
        // A cleanup write must never replace the dispatch's own result or error.
        traceWarn(`direct child progress cleanup: ${String(err)}`);
      }
    }
    if (!entry.done) publishState(at);

    return {
      signal: controller.signal,
      spawn(childProcess): void {
        if (entry.done || closed) {
          terminate(childProcess);
          return;
        }
        const spawnedAt = now();
        if (!entry.started) {
          entry.child = { ...entry.child, startedAt: spawnedAt };
          entry.started = true;
        }
        const pid =
          typeof childProcess.pid === "number" && childProcess.pid > 0
            ? childProcess.pid
            : undefined;
        const identityNow = selfIdentity();
        entry.process = childProcess;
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
        entry.exitHandler = () => finish();
        entry.errorHandler = () => finish();
        if (typeof childProcess.once === "function") {
          childProcess.once("exit", entry.exitHandler);
          childProcess.once("error", entry.errorHandler);
        }
        if (
          (childProcess.exitCode !== null && childProcess.exitCode !== undefined) ||
          (childProcess.signalCode !== null && childProcess.signalCode !== undefined)
        )
          finish(spawnedAt);
        else publishState(spawnedAt);
      },
      progress(state): void {
        if (entry.done || closed) return;
        const progressedAt = now();
        if (state.done) {
          entry.child = { ...entry.child, lastActivityAt: progressedAt };
          finish(progressedAt);
          return;
        }
        if (!entry.started) {
          entry.child = { ...entry.child, startedAt: progressedAt };
          entry.started = true;
        }
        entry.child = { ...entry.child, lastActivityAt: progressedAt, alive: true };
        publishState(progressedAt);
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

/** Spawn a reviewer through the same durable progress session as a direct dispatcher. */
export async function spawnWithDirectProgress(
  o: { observer?: DirectProgressObserver; identity: DirectChildIdentity },
  spec: DispatchSpec,
  opts: SpawnOptions,
): Promise<DispatchResult> {
  const child = o.observer?.start(o.identity, opts.signal);
  if (child === undefined) return await spawnSpecialist(spec, opts);
  const onProgress = opts.onProgress;
  const onStdin = opts.onStdin;
  try {
    return await spawnSpecialist(spec, {
      ...opts,
      signal: child.signal,
      onProgress: (state) => {
        try {
          onProgress?.(state);
        } finally {
          child.progress(state);
        }
      },
      onStdin: (stdin, childProcess) => {
        try {
          onStdin?.(stdin, childProcess);
        } finally {
          child.spawn(childProcess);
        }
      },
    });
  } finally {
    child.finish();
  }
}
