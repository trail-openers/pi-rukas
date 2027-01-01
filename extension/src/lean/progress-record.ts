/** Durable owner and child facts for a lean run.
 *
 * The step log is the host's read-only surface, including when the dispatch deck is quiet. A child
 * record is written at dispatch and turn boundaries; a read refreshes only liveness that a recorded
 * process identity can prove and persists that refresh. Unknown is not presented as either live or dead.
 */
import {
  type OwnerIdentity,
  judgeOwner,
  processAliveAndNotZombie,
  selfIdentity,
  validHost,
} from "../process-liveness.ts";
import { isLine } from "./state-dispatches.ts";
import type { LeanRun, LeanState, Outcome } from "./state.ts";

/** The current direct dispatch, or the last one when the step has no live child. */
export interface ChildProgressRecord {
  role: string;
  startedAt: number;
  /** Epoch ms of the last observed child turn boundary. */
  lastActivityAt: number;
  /** One-based dispatch number within this step. */
  attempt: number;
  /** The step's numeric suffix, when available. */
  stepAttempt?: number;
  /** Undefined means the recorded process identity cannot prove either answer. */
  alive?: boolean;
  pid?: number;
  host?: string;
  pidns?: string;
  startTime?: string;
}

/** The process holding the run lock, refreshed by {@link refreshRunRecord}. */
export interface RunOwner extends OwnerIdentity {
  alive?: boolean;
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPid(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function validNamespace(value: unknown): boolean {
  return typeof value === "string" && (/^\d+$/.test(value) || value === "-");
}

function validStartTime(value: unknown): boolean {
  return typeof value === "string" && (/^\d+$/.test(value) || value === "-");
}

/** Why a child progress value is not a durable record, or `undefined`. */
export function childProgressProblem(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome child must be an object";
  const child = value as Record<string, unknown>;
  if (!isLine(child.role, 100))
    return "outcome child.role must be a printable single line of at most 100 characters";
  if (!isTime(child.startedAt) || !isTime(child.lastActivityAt))
    return "outcome child startedAt and lastActivityAt must be non-negative finite times";
  if (!Number.isSafeInteger(child.attempt) || (child.attempt as number) < 1)
    return "outcome child.attempt must be a positive integer";
  if (
    child.stepAttempt !== undefined &&
    (!Number.isSafeInteger(child.stepAttempt) || (child.stepAttempt as number) < 0)
  )
    return "outcome child.stepAttempt must be a non-negative integer";
  if (child.alive !== undefined && typeof child.alive !== "boolean")
    return "outcome child.alive must be a boolean when present";
  if (child.pid !== undefined && !isPid(child.pid))
    return "outcome child.pid must be a positive integer";
  if (child.host !== undefined && (typeof child.host !== "string" || !validHost(child.host)))
    return "outcome child.host must be a valid host name";
  if (child.pidns !== undefined && !validNamespace(child.pidns))
    return "outcome child.pidns must be a decimal namespace inode or '-'";
  if (child.startTime !== undefined && !validStartTime(child.startTime))
    return "outcome child.startTime must be a decimal start time or '-'";
  return undefined;
}

/** Rebuild a validated child without carrying unvalidated fields through the loader. */
export function childProgressField(value: unknown): { child?: ChildProgressRecord } {
  if (value === undefined || childProgressProblem(value) !== undefined) return {};
  const child = value as ChildProgressRecord;
  return {
    child: {
      role: child.role,
      startedAt: child.startedAt,
      lastActivityAt: child.lastActivityAt,
      attempt: child.attempt,
      ...(child.stepAttempt === undefined ? {} : { stepAttempt: child.stepAttempt }),
      ...(child.alive === undefined ? {} : { alive: child.alive }),
      ...(child.pid === undefined ? {} : { pid: child.pid }),
      ...(child.host === undefined ? {} : { host: child.host }),
      ...(child.pidns === undefined ? {} : { pidns: child.pidns }),
      ...(child.startTime === undefined ? {} : { startTime: child.startTime }),
    },
  };
}

export function liveChildField(value: unknown): { liveChild?: ChildProgressRecord } {
  const field = childProgressField(value);
  return field.child === undefined ? {} : { liveChild: field.child };
}

export function noChildSinceProblem(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return isTime(value) ? undefined : "outcome noChildSince must be a non-negative finite time";
}

export function noChildSinceField(value: unknown): { noChildSince?: number } {
  return noChildSinceProblem(value) === undefined && isTime(value) ? { noChildSince: value } : {};
}

/** The identity of the process that acquired the run lock. */
export function currentRunOwner(): RunOwner {
  return { ...selfIdentity(), alive: true };
}

export function runOwnerProblem(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "run owner must be an object";
  const owner = value as Record<string, unknown>;
  if (
    typeof owner.host !== "string" ||
    !validHost(owner.host) ||
    !validNamespace(owner.pidns) ||
    !isPid(owner.pid) ||
    !validStartTime(owner.startTime)
  )
    return "run owner must carry host, pidns, pid and startTime identity fields with their declared types";
  if (owner.alive !== undefined && typeof owner.alive !== "boolean")
    return "run owner.alive must be a boolean when present";
  return undefined;
}

export function runOwnerField(value: unknown): { owner?: RunOwner } {
  if (value === undefined || runOwnerProblem(value) !== undefined) return {};
  const owner = value as RunOwner;
  return {
    owner: {
      host: owner.host,
      pidns: owner.pidns,
      pid: owner.pid,
      startTime: owner.startTime,
      ...(owner.alive === undefined ? {} : { alive: owner.alive }),
    },
  };
}

type ChildFields = {
  child?: ChildProgressRecord;
  liveChild?: ChildProgressRecord;
  noChildSince?: number;
};

function withoutChildlessTime(fields: ChildFields): ChildFields {
  if (!Object.prototype.hasOwnProperty.call(fields, "noChildSince")) return fields;
  const { noChildSince: _ignored, ...rest } = fields;
  return rest;
}

/** Refresh only facts proved by a recorded local process identity. */
function refreshChildFields(fields: ChildFields): ChildFields {
  const child = fields.child;
  if (child === undefined) return fields;
  if (child.alive === false) {
    return fields.noChildSince === undefined
      ? { ...fields, noChildSince: child.lastActivityAt }
      : fields;
  }
  if (child.alive !== true) return withoutChildlessTime(fields);
  // A dispatch seam without a pid has no process to probe. Its end callback remains authoritative.
  if (child.pid === undefined) return withoutChildlessTime(fields);
  const host = child.host;
  const pidns = child.pidns;
  const startTime = child.startTime;
  if (host === undefined || pidns === undefined || startTime === undefined || startTime === "-")
    return withoutChildlessTime({ ...fields, child: { ...child, alive: undefined } });
  const self = selfIdentity();
  const identity: OwnerIdentity = {
    host,
    pidns,
    pid: child.pid,
    startTime,
  };
  const verdict = judgeOwner(identity, self);
  if (verdict === "foreign")
    return withoutChildlessTime({ ...fields, child: { ...child, alive: undefined } });
  const alive = verdict === "dead" ? false : processAliveAndNotZombie(child.pid);
  if (alive === false) {
    return {
      ...fields,
      child: { ...child, alive: false },
      noChildSince: fields.noChildSince ?? child.lastActivityAt,
    };
  }
  if (alive === undefined)
    return withoutChildlessTime({ ...fields, child: { ...child, alive: undefined } });
  return withoutChildlessTime({ ...fields, child: { ...child, alive: true } });
}

/** Refresh the older live row without letting it hide a newer ended dispatch. */
function refreshLiveChildFields(fields: ChildFields): ChildFields {
  const live = fields.liveChild;
  if (live === undefined) return fields;
  const refreshed = refreshChildFields({ child: live }).child;
  if (refreshed === undefined) return fields;
  if (
    refreshed.alive === true ||
    (refreshed.alive === undefined && (fields.child === undefined || fields.child.alive === true))
  )
    return { ...fields, liveChild: refreshed, noChildSince: undefined };
  const { liveChild: _ended, ...rest } = fields;
  return {
    ...rest,
    ...(fields.child === undefined || fields.child.alive === false
      ? { noChildSince: fields.noChildSince ?? live.lastActivityAt }
      : {}),
  };
}

/** Attach the process that currently holds the lock to an unfinished run. */
export function withCurrentOwner(run: LeanRun): LeanRun {
  return { ...run, owner: currentRunOwner() };
}

/** Write the write-ahead step, including the initial childless timestamp for a direct step. */
export function writeAheadStep(run: LeanRun, key: string, state: LeanState, at: number): LeanRun {
  return {
    ...run,
    steps: [
      ...run.steps,
      {
        key,
        state,
        startedAt: at,
        ...(state === "direct" ? { progress: { noChildSince: at } } : {}),
      },
    ],
  };
}

/** Mark an open direct child ended before a kill, error or resume is persisted. */
export function closeDirectChild(
  run: LeanRun,
  key: string,
  state: LeanState,
  now: () => number,
  noteProgress: (fields: Partial<Outcome>) => void,
  final = false,
): void {
  if (state !== "direct") return;
  const step = run.steps.find((s) => s.key === key);
  const progress = step?.progress;
  if (final) {
    const child = progress?.child;
    const live = progress?.liveChild ?? child;
    if (
      child === undefined &&
      progress?.liveChild === undefined &&
      progress?.noChildSince !== undefined
    )
      return;
    noteProgress({
      ...(child === undefined ? {} : { child: { ...child, alive: false } }),
      liveChild: undefined,
      noChildSince:
        progress?.noChildSince ?? child?.lastActivityAt ?? live?.lastActivityAt ?? now(),
    });
    return;
  }
  const liveChild = progress?.liveChild;
  if (liveChild !== undefined) {
    const refreshed = refreshChildFields({ child: liveChild }).child;
    if (refreshed?.alive === true || refreshed?.alive === undefined) {
      noteProgress({ liveChild: refreshed, noChildSince: undefined });
      return;
    }
    if (progress?.child?.alive === true) {
      noteProgress({ liveChild: undefined, noChildSince: undefined });
      return;
    }
    noteProgress({
      liveChild: undefined,
      ...(progress === undefined || progress.child === undefined || progress.child.alive === false
        ? { noChildSince: progress?.noChildSince ?? liveChild.lastActivityAt }
        : {}),
    });
    return;
  }
  const child = step?.progress?.child;
  if (child === undefined) {
    if (step?.progress !== undefined && step.progress.noChildSince === undefined)
      noteProgress({ noChildSince: now() });
    return;
  }
  if (child.alive === false) {
    if (step?.progress?.noChildSince === undefined)
      noteProgress({ noChildSince: child.lastActivityAt });
    return;
  }
  if (child.alive !== true) return;
  if (child.pid !== undefined) {
    const refreshed = refreshChildFields({
      child,
      noChildSince: step?.progress?.noChildSince,
    });
    noteProgress({
      child: refreshed.child,
      noChildSince:
        refreshed.child?.alive === false
          ? (refreshed.noChildSince ?? child.lastActivityAt)
          : refreshed.noChildSince,
    });
    return;
  }
  // A pending row without a process identity belongs to the process that left it; it is not live.
  noteProgress({ child: { ...child, alive: false }, noChildSince: now() });
}

/** The mutable progress writes belonging to one engine step. */
export interface StepProgress {
  readonly current: LeanRun;
  noteProgress(fields: Partial<Outcome>): void;
  registerProgressClose(
    close: () => void | Promise<void>,
    options?: { drainHandler?: boolean },
  ): void;
  closePending(): void;
  close(): Promise<void>;
}

/** Keep progress writes and cut invalidation together; the engine only owns routing. */
export function createStepProgress(
  initial: LeanRun,
  key: string,
  state: LeanState,
  now: () => number,
  save: (run: LeanRun) => void,
): StepProgress {
  let current = initial;
  let accepting = true;
  let closePromise: Promise<void> | undefined;
  const closers = new Set<() => void | Promise<void>>();
  const noteProgress = (fields: Partial<Outcome>): void => {
    if (!accepting) return;
    current = {
      ...current,
      steps: current.steps.map((s) => {
        if (s.key !== key) return s;
        const progress = { ...s.progress, ...fields };
        for (const [field, value] of Object.entries(fields))
          if (value === undefined) delete progress[field as keyof typeof progress];
        return { ...s, progress };
      }),
    };
    save(current);
  };
  const closePending = (): void => closeDirectChild(current, key, state, now, noteProgress);
  const registerProgressClose = (
    close: () => void | Promise<void>,
    _options?: { drainHandler?: boolean },
  ): void => {
    if (!accepting) {
      try {
        void Promise.resolve(close()).catch(() => undefined);
      } catch {
        // A closer registered after settlement cannot affect the record it already closed.
      }
    } else closers.add(close);
  };
  const close = (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closePromise = (async () => {
      const pendingClosers: Array<void | Promise<void>> = [];
      let failure: unknown;
      try {
        for (const close of closers) {
          try {
            pendingClosers.push(close());
          } catch (err) {
            failure ??= err;
          }
        }
      } finally {
        try {
          closeDirectChild(current, key, state, now, noteProgress, true);
        } catch (err) {
          failure ??= err;
        } finally {
          // No late callback may overwrite the terminal step after this point.
          accepting = false;
          closers.clear();
        }
      }
      const settled = await Promise.allSettled(pendingClosers);
      for (const result of settled)
        if (result.status === "rejected" && failure === undefined) failure = result.reason;
      if (failure !== undefined) throw failure;
    })();
    return closePromise;
  };
  return {
    get current() {
      return current;
    },
    noteProgress,
    registerProgressClose,
    closePending,
    close,
  };
}

function refreshOutcome(outcome: Outcome, refresh: (fields: ChildFields) => ChildFields): Outcome {
  const { child: _child, liveChild: _liveChild, noChildSince: _since, ...rest } = outcome;
  return { ...rest, ...refresh(outcome) };
}

/** A finished run has no live child, even if its last writer was cut before marking one ended. */
function endLiveChildren<T extends ChildFields>(
  fields: T | undefined,
  preserveProvenLive = false,
): T | undefined {
  if (fields === undefined) return undefined;
  const live =
    fields.child?.alive === true
      ? fields.child
      : fields.liveChild?.alive === true
        ? fields.liveChild
        : undefined;
  if (live === undefined) return fields;
  const ended = { ...fields };
  if (preserveProvenLive) {
    // A dead run owner says nothing about a child that its own identity still proves alive.
    const keepChild = fields.child?.alive === true && fields.child.pid !== undefined;
    const keepOlder = fields.liveChild?.alive === true && fields.liveChild.pid !== undefined;
    if (fields.child?.alive === true && !keepChild) ended.child = { ...fields.child, alive: false };
    if (fields.liveChild?.alive === true && !keepOlder) ended.liveChild = undefined;
    ended.noChildSince =
      keepChild || keepOlder ? undefined : (fields.noChildSince ?? live.lastActivityAt);
    return ended;
  }
  if (fields.child?.alive === true) ended.child = { ...fields.child, alive: false };
  ended.liveChild = undefined;
  ended.noChildSince = fields.noChildSince ?? live.lastActivityAt;
  return ended;
}

/** Refresh owner and child liveness; the store persists a changed record after a read. */
export function refreshRunRecord(run: LeanRun): LeanRun {
  let owner = run.result === undefined ? run.owner : undefined;
  if (owner !== undefined) {
    const verdict = judgeOwner(owner, selfIdentity());
    const alive =
      verdict === "foreign"
        ? undefined
        : verdict === "dead"
          ? false
          : processAliveAndNotZombie(owner.pid);
    owner = {
      host: owner.host,
      pidns: owner.pidns,
      pid: owner.pid,
      startTime: owner.startTime,
      ...(alive === undefined ? {} : { alive }),
    };
  }
  const refresh = (fields: ChildFields): ChildFields =>
    refreshLiveChildFields(refreshChildFields(fields));
  const steps = run.steps.map((step) => {
    let progress = step.progress === undefined ? undefined : refresh(step.progress);
    let outcome = step.outcome === undefined ? undefined : refreshOutcome(step.outcome, refresh);
    const ownerDied = step.outcome === undefined && owner?.alive === false;
    if (run.result !== undefined || ownerDied) {
      const preserveProvenLive = run.result === undefined && ownerDied;
      progress = endLiveChildren(progress, preserveProvenLive);
      outcome = endLiveChildren(outcome, preserveProvenLive);
    }
    return {
      ...step,
      ...(progress === undefined ? {} : { progress }),
      ...(outcome === undefined ? {} : { outcome }),
    };
  });
  const refreshed = { ...run, owner, steps };
  return JSON.stringify(refreshed) === JSON.stringify(run) ? run : refreshed;
}
