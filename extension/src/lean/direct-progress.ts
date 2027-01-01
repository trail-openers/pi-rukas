/** Durable, read-time visibility for the children dispatched by one direct step. */
import type { ChildProcess } from "node:child_process";
import type { SpawnOptions } from "../pi-event-shapes.ts";
import { selfIdentity, startTimeOfPid } from "../process-liveness.ts";
import type { RunningState } from "../progress.ts";
import { isGroupChild, killProcessTree, reapProcessGroup } from "../spawn-kill.ts";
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
  resolveClosed: () => void;
  controller: AbortController;
  cleanup: () => void;
}

export interface DirectChildIdentity {
  role: string;
  tag?: string;
  runId?: string;
}

export interface DirectChildProgress {
  readonly signal: AbortSignal;
  /** Resolves when the owning step is closed, not on an ordinary child end. */
  readonly closed: Promise<void>;
  spawn(child: ChildProcess): void;
  progress(state: RunningState): void;
  finish(at?: number): void;
}

export interface DirectProgressObserver {
  start(identity: DirectChildIdentity, signal?: AbortSignal): DirectChildProgress;
  track?<T>(promise: Promise<T>): Promise<T>;
}

export interface DirectProgressSession extends DirectProgressObserver {
  wrap(dispatch: BuildDispatch): BuildDispatch;
  /** Stop this step's dispatches, invalidate late callbacks, and drain its wrappers. */
  close(): Promise<void>;
}

const inertChild = (): DirectChildProgress => {
  const controller = new AbortController();
  controller.abort();
  return {
    signal: controller.signal,
    closed: Promise.resolve(),
    spawn: () => undefined,
    progress: () => undefined,
    finish: () => undefined,
  };
};

/** Wrap a direct dispatcher without changing its result or budget behaviour. */
export function createDirectProgress(ctx: HandlerCtx): DirectProgressSession {
  const priorProgress = ctx.run.steps.find((step) => step.key === ctx.stepKey)?.progress;
  const priorAttempt = Math.max(
    priorProgress?.child?.attempt ?? 0,
    priorProgress?.liveChild?.attempt ?? 0,
  );
  let nextAttempt = priorAttempt;
  const suffix = Number(ctx.stepKey?.split(":").pop());
  const stepAttempt = Number.isSafeInteger(suffix) && suffix >= 0 ? suffix : undefined;
  const entries = new Map<number, Entry>();
  const pending = new Set<Promise<unknown>>();
  const priorLive = [priorProgress?.child, priorProgress?.liveChild].filter(
    (child): child is ChildProgressRecord => child !== undefined && child.alive === true,
  );
  let childlessSince = priorProgress?.noChildSince;
  let childlessAttempt = priorProgress?.child?.attempt;
  let closed = false;
  let closePromise: Promise<void> | undefined;

  const liveEntries = (): Entry[] =>
    [...entries.values()]
      .filter((entry) => !entry.done && entry.child.alive === true)
      .sort((a, b) => b.child.attempt - a.child.attempt);

  const publishState = (at: number): void => {
    if (closed) return;
    const latest = [...entries.values()].sort((a, b) => b.child.attempt - a.child.attempt)[0];
    if (latest === undefined) return;
    const live = [...liveEntries(), ...priorLive.map((child) => ({ child }))].sort(
      (a, b) => b.child.attempt - a.child.attempt,
    );
    const olderLive = live.find((entry) => entry.child.attempt !== latest.child.attempt);
    if (live.length > 0 || latest.child.alive === undefined) {
      childlessSince = undefined;
    } else if (childlessAttempt !== latest.child.attempt || childlessSince === undefined) {
      childlessSince = at;
      childlessAttempt = latest.child.attempt;
    }
    ctx.noteProgress?.({
      child: latest.child,
      liveChild: olderLive?.child,
      noChildSince:
        live.length === 0 && latest.child.alive !== undefined ? childlessSince : undefined,
    });
  };

  const close = (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    if (closed) return Promise.resolve();
    const at = ctx.now();
    const reaping: Promise<unknown>[] = [];
    let failure: unknown;
    for (const entry of entries.values()) {
      entry.cleanup();
      entry.resolveClosed();
      entry.done = true;
      entry.child = { ...entry.child, alive: false };
    }
    // The prior session is not a live child of this closing session.
    priorLive.length = 0;
    // Publish the final row while writes are still accepted. Late callbacks are invalidated
    // immediately afterwards, before any asynchronous drain can finish.
    try {
      publishState(at);
    } catch (err) {
      failure ??= err;
    }
    closed = true;
    for (const entry of entries.values()) {
      try {
        if (!entry.controller.signal.aborted) entry.controller.abort();
        const child = entry.process;
        if (
          child !== undefined &&
          child.exitCode === null &&
          child.signalCode === null &&
          typeof child.kill === "function"
        ) {
          killProcessTree(child);
          if (isGroupChild(child)) reaping.push(reapProcessGroup(child));
        }
      } catch (err) {
        failure ??= err;
      }
    }
    closePromise = Promise.allSettled([...pending, ...reaping]).then(() => {
      entries.clear();
      if (failure !== undefined) throw failure;
    });
    return closePromise;
  };
  ctx.registerProgressClose?.(close, { drainHandler: true });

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
    let resolveClosed!: () => void;
    const closedSignal = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const entry: Entry = {
      child: {
        role: identity.role,
        startedAt: at,
        lastActivityAt: at,
        attempt,
        ...(stepAttempt === undefined ? {} : { stepAttempt }),
        alive: false,
      },
      done: false,
      started: false,
      resolveClosed,
      controller,
      cleanup: () => {
        parentSignal?.removeEventListener("abort", abort);
        if (
          entry.process !== undefined &&
          entry.exitHandler !== undefined &&
          typeof entry.process.off === "function"
        )
          entry.process.off("exit", entry.exitHandler);
      },
    };
    childlessSince = undefined;
    childlessAttempt = undefined;
    entries.set(attempt, entry);
    publishState(at);

    const finish = (finishedAt?: number): void => {
      if (entry.done || closed) return;
      entry.done = true;
      entry.cleanup();
      entry.child = { ...entry.child, alive: false };
      try {
        publishState(finishedAt ?? ctx.now());
      } catch (err) {
        // The dispatch already has its outcome; a cleanup write must not replace it.
        traceWarn(`direct child progress cleanup: ${String(err)}`);
      }
    };

    return {
      signal: controller.signal,
      closed: closedSignal,
      spawn(childProcess): void {
        if (entry.done || closed) return;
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
        entry.exitHandler = () => finish();
        childProcess.once("exit", entry.exitHandler);
        const exited =
          (childProcess.exitCode !== null && childProcess.exitCode !== undefined) ||
          (childProcess.signalCode !== null && childProcess.signalCode !== undefined);
        if (exited) finish(spawnedAt);
        else publishState(spawnedAt);
      },
      progress(state): void {
        if (entry.done || closed) return;
        const at = ctx.now();
        if (state.done) {
          entry.child = { ...entry.child, lastActivityAt: at };
          finish(at);
          return;
        }
        if (!entry.started) {
          entry.child = { ...entry.child, startedAt: at };
          entry.started = true;
        }
        entry.child = { ...entry.child, lastActivityAt: at, alive: true };
        publishState(at);
      },
      finish,
    };
  };

  const track = <T>(promise: Promise<T>): Promise<T> => {
    pending.add(promise);
    void promise.then(
      () => pending.delete(promise),
      () => pending.delete(promise),
    );
    return promise;
  };

  const wrap =
    (dispatch: BuildDispatch): BuildDispatch =>
    async (spec, opts) => {
      const child = start(spec, opts.signal);
      let removeAbortListener = (): void => undefined;
      const call = (async () => {
        if (child.signal.aborted) throw new Error("direct child dispatch aborted");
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
        const aborted = new Promise<never>((_resolve, reject) => {
          const onAbort = (): void => reject(new Error("direct child dispatch aborted"));
          removeAbortListener = () => child.signal.removeEventListener("abort", onAbort);
          if (child.signal.aborted) onAbort();
          else child.signal.addEventListener("abort", onAbort, { once: true });
        });
        try {
          return await Promise.race([
            dispatch(spec, { ...opts, signal: child.signal, onProgress, onStdin }),
            aborted,
          ]);
        } finally {
          removeAbortListener();
          child.finish();
        }
      })();
      return await track(call);
    };

  return { start, track, wrap, close };
}

/** Spawn a reviewer through the same durable progress session as a direct dispatcher. */
export async function spawnWithDirectProgress(
  o: { observer?: DirectProgressObserver; identity: DirectChildIdentity },
  spec: DispatchSpec,
  opts: SpawnOptions,
): Promise<DispatchResult> {
  const child = o.observer?.start(o.identity, opts.signal);
  if (child === undefined) return spawnSpecialist(spec, opts);
  if (child.signal.aborted) throw new Error("direct child dispatch aborted");
  const onProgress = opts.onProgress;
  const onStdin = opts.onStdin;
  const call = (async () => {
    const stopped = child.closed.then(() => {
      throw new Error("direct child dispatch aborted");
    });
    try {
      return await Promise.race([
        spawnSpecialist(spec, {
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
        }),
        stopped,
      ]);
    } finally {
      child.finish();
    }
  })();
  return await (o.observer?.track?.(call) ?? call);
}
