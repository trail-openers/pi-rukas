/** Durable, read-time visibility for the children dispatched by one direct step. */
import type { ChildProcess } from "node:child_process";
import type { SpawnOptions } from "../pi-event-shapes.ts";
import { selfIdentity, startTimeOfPid } from "../process-liveness.ts";
import type { RunningState } from "../progress.ts";
import { isGroupChild, killProcessTree, reapProcessGroup } from "../spawn-kill.ts";
import { spawnSpecialist } from "../spawn.ts";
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
  readonly closed?: Promise<void>;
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
  /** Stop and drain this step's dispatch wrappers; late callbacks cannot write the old step. */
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

/**
 * Wrap a direct dispatcher without changing its result or budget behaviour. The record starts as
 * childless, becomes live at spawn or the first observed turn, and returns to childless at child end.
 */
export function createDirectProgress(ctx: HandlerCtx): DirectProgressSession {
  const priorAttempt =
    ctx.run.steps.find((step) => step.key === ctx.stepKey)?.progress?.child?.attempt ?? 0;
  let nextAttempt = priorAttempt;
  let publishedAttempt = priorAttempt;
  const suffix = Number(ctx.stepKey?.split(":").pop());
  const stepAttempt = Number.isSafeInteger(suffix) && suffix >= 0 ? suffix : undefined;
  const entries = new Map<number, Entry>();
  const pending = new Set<Promise<unknown>>();
  let closed = false;
  let closePromise: Promise<void> | undefined;

  const liveEntries = (): Entry[] =>
    [...entries.values()]
      .filter((entry) => !entry.done && entry.child.alive === true)
      .sort((a, b) => b.child.attempt - a.child.attempt);

  const publishState = (at: number): void => {
    if (closed) return;
    const live = liveEntries();
    const candidate = [...entries.values()].sort((a, b) => b.child.attempt - a.child.attempt)[0];
    // The newest dispatch owns the row; an older completion can never move its attempt backwards.
    if (candidate === undefined || candidate.child.attempt < publishedAttempt) return;
    publishedAttempt = candidate.child.attempt;
    if (live.length > 0) {
      // Another dispatch may still be live even when the newest row is pending or ended. Clear the
      // childless timestamp, but never promote that newest row to live on somebody else's behalf.
      ctx.noteProgress?.({ child: candidate.child, noChildSince: undefined });
    } else if (candidate.child.alive === undefined) {
      // An inconclusive identity is unknown, not a dead child and not proof of a childless step.
      ctx.noteProgress?.({ child: candidate.child, noChildSince: undefined });
    } else {
      ctx.noteProgress?.({
        child: { ...candidate.child, alive: false },
        noChildSince: at,
      });
    }
  };

  const close = (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    if (closed) return Promise.resolve();
    const reaping: Promise<unknown>[] = [];
    const needsPublish = [...entries.values()].some(
      (entry) => !entry.done || entry.child.alive !== false,
    );
    // End every entry before publishing the final row. Otherwise a concurrent pending dispatch can
    // leave the last write saying `alive: false` with no childless timestamp even though close has
    // just killed the older live child.
    for (const entry of entries.values()) {
      entry.cleanup();
      entry.resolveClosed();
      entry.done = true;
      entry.child = { ...entry.child, alive: false };
    }
    let publishFailed = false;
    let publishError: unknown;
    try {
      if (needsPublish) publishState(ctx.now());
    } catch (err) {
      publishFailed = true;
      publishError = err;
    }
    // Invalidate late callbacks only after the final durable write; afterwards they are inert.
    closed = true;
    for (const entry of entries.values()) {
      if (!entry.controller.signal.aborted) entry.controller.abort();
      const child = entry.process;
      if (child?.exitCode === null && child.signalCode === null) {
        killProcessTree(child);
        if (isGroupChild(child)) reaping.push(reapProcessGroup(child));
      }
    }
    // The wrappers race their dispatch against this abort, so even a stub that never answers
    // cannot keep the handler (or the run lock) alive after the cut.
    closePromise = Promise.allSettled([...pending, ...reaping]).then(() => {
      entries.clear();
      if (publishFailed) throw publishError;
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
    entries.set(attempt, entry);
    publishState(at);

    const finish = (finishedAt?: number): void => {
      if (entry.done || closed) return;
      entry.done = true;
      entry.cleanup();
      entry.child = { ...entry.child, alive: false };
      publishState(finishedAt ?? ctx.now());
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
        if (typeof childProcess.once === "function") childProcess.once("exit", entry.exitHandler);
        publishState(spawnedAt);
        const exited =
          (childProcess.exitCode !== null && childProcess.exitCode !== undefined) ||
          (childProcess.signalCode !== null && childProcess.signalCode !== undefined);
        if (exited) finish(spawnedAt);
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
  const onProgress = opts.onProgress;
  const onStdin = opts.onStdin;
  const call = (async () => {
    const stopped =
      child.closed === undefined
        ? new Promise<never>(() => undefined)
        : child.closed.then(() => {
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
