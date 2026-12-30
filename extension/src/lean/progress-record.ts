/**
 * lean/progress-record — the durable, read-time view of a run's owner and child.
 *
 * A step's `progress` is written while the handler is still running. The child record names the
 * dispatch attempt and the last turn boundary; `noChildSince` is set when the last child ends. The
 * process identity is optional: dispatch seams that do not expose a pid (including test stubs) still
 * get the same role/attempt/timing record. `loadRun` refreshes liveness from a recorded pid, so a
 * crashed child or owner is not presented as live merely because the last write said it was alive.
 */
import {
  type OwnerIdentity,
  judgeOwner,
  processAliveAndNotZombie,
  selfIdentity,
  startTimeOfPid,
  validHost,
} from "../process-liveness.ts";
import { isLine } from "./state-dispatches.ts";
import type { LeanRun, LeanState, Outcome } from "./state.ts";

/** The current dispatch within one direct step. `attempt` is one-based, unlike the step key suffix. */
export interface ChildProgressRecord {
  role: string;
  startedAt: number;
  /** Epoch ms of the last observed child turn boundary (or dispatch start). */
  lastActivityAt: number;
  /** One-based dispatch number within this step, including re-buys and fix rounds. */
  attempt: number;
  /** The step attempt suffix, when the engine supplied its step key. */
  stepAttempt?: number;
  alive: boolean;
  /** Local child pid, when the spawn seam exposed one. */
  pid?: number;
  /** Host and pid namespace that make the pid probe meaningful. */
  host?: string;
  pidns?: string;
  /** `/proc` start time for `pid`, when it was readable. */
  startTime?: string;
}

/** The process holding the run, with liveness refreshed by the record reader. */
export interface RunOwner extends OwnerIdentity {
  alive?: boolean;
}

function isTime(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPid(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** Why a child progress value is not a valid durable record, or `undefined`. */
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
  if (typeof child.alive !== "boolean") return "outcome child.alive must be a boolean";
  if (child.pid !== undefined && !isPid(child.pid))
    return "outcome child.pid must be a positive integer";
  if (child.host !== undefined && (typeof child.host !== "string" || !validHost(child.host)))
    return "outcome child.host must be a valid host name";
  if (
    child.pidns !== undefined &&
    (typeof child.pidns !== "string" || (!/^\d+$/.test(child.pidns) && child.pidns !== "-"))
  )
    return "outcome child.pidns must be a decimal namespace inode or '-'";
  if (
    child.startTime !== undefined &&
    (typeof child.startTime !== "string" ||
      (!/^\d+$/.test(child.startTime) && child.startTime !== "-"))
  )
    return "outcome child.startTime must be a decimal start time or '-'";
  return undefined;
}

/** Rebuild a validated child record without carrying unvalidated fields through the loader. */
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
      alive: child.alive,
      ...(child.pid === undefined ? {} : { pid: child.pid }),
      ...(child.host === undefined ? {} : { host: child.host }),
      ...(child.pidns === undefined ? {} : { pidns: child.pidns }),
      ...(child.startTime === undefined ? {} : { startTime: child.startTime }),
    },
  };
}

/** Why a childless-since timestamp is not a valid durable value, or `undefined`. */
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

/** Why a run-owner value is not a valid durable identity, or `undefined`. */
export function runOwnerProblem(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "run owner must be an object";
  const owner = value as Record<string, unknown>;
  const { host, pidns, pid, startTime } = owner;
  if (
    typeof host !== "string" ||
    !validHost(host) ||
    typeof pidns !== "string" ||
    (!/^\d+$/.test(pidns) && pidns !== "-") ||
    !isPid(pid) ||
    typeof startTime !== "string" ||
    (!/^\d+$/.test(startTime) && startTime !== "-")
  )
    return "run owner must carry host, pidns, pid and startTime identity fields with their declared types";
  if (owner.alive !== undefined && typeof owner.alive !== "boolean")
    return "run owner.alive must be a boolean";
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

type ChildFields = { child?: ChildProgressRecord; noChildSince?: number };

/**
 * Refresh only facts that can be proved from a recorded local pid. A false `alive` is never
 * promoted back to true: normal child end and a crashed child are both terminal observations.
 */
function refreshChildFields(fields: ChildFields): ChildFields {
  const child = fields.child;
  if (child === undefined) return fields;
  let alive = child.alive;
  if (alive && child.pid !== undefined) {
    const self = selfIdentity();
    const identity: OwnerIdentity = {
      host: child.host ?? self.host,
      pidns: child.pidns ?? self.pidns,
      pid: child.pid,
      startTime: child.startTime ?? "-",
    };
    const knownStart = child.startTime !== undefined && child.startTime !== "-";
    const verdict = judgeOwner(identity, self);
    alive =
      knownStart &&
      verdict === "alive" &&
      startTimeOfPid(child.pid) === child.startTime &&
      processAliveAndNotZombie(child.pid);
  }
  if (alive) {
    if (child.alive && fields.noChildSince === undefined) return fields;
    return { ...fields, child: { ...child, alive: true }, noChildSince: undefined };
  }
  if (!child.alive && fields.noChildSince !== undefined) return fields;
  return {
    ...fields,
    child: { ...child, alive: false },
    // A stale write-ahead timestamp is not evidence of when this child stopped.
    noChildSince: child.lastActivityAt,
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

/** Mark the open direct step's child ended before a kill, error or resume is persisted. */
export function closeDirectChild(
  run: LeanRun,
  key: string,
  state: LeanState,
  now: () => number,
  noteProgress: (fields: Partial<Outcome>) => void,
): void {
  if (state !== "direct") return;
  const child = run.steps.find((s) => s.key === key)?.progress?.child;
  if (child?.alive !== true) return;
  noteProgress({ child: { ...child, alive: false }, noChildSince: now() });
}

/** The mutable progress writes belonging to one engine step. */
export interface StepProgress {
  readonly current: LeanRun;
  noteProgress(fields: Partial<Outcome>): void;
  registerProgressClose(close: () => void): void;
  /** Close a child left by a previous process without ending this visit's progress writes. */
  closePending(): void;
  /** Persist the final child state, then invalidate this visit and its late callbacks. */
  close(): void;
}

/** Keep step progress writes and their cut invalidation together; the engine only owns routing. */
export function createStepProgress(
  initial: LeanRun,
  key: string,
  state: LeanState,
  now: () => number,
  save: (run: LeanRun) => void,
): StepProgress {
  let current = initial;
  let accepting = true;
  const closers = new Set<() => void>();
  const noteProgress = (fields: Partial<Outcome>): void => {
    if (!accepting) return;
    current = {
      ...current,
      steps: current.steps.map((s) =>
        s.key === key ? { ...s, progress: { ...s.progress, ...fields } } : s,
      ),
    };
    save(current);
  };
  const closePending = (): void => closeDirectChild(current, key, state, now, noteProgress);
  const registerProgressClose = (close: () => void): void => {
    if (!accepting) close();
    else closers.add(close);
  };
  const close = (): void => {
    if (!accepting) return;
    try {
      closePending();
    } finally {
      accepting = false;
      for (const close of closers) close();
      closers.clear();
    }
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

/** Refresh owner and open-step child liveness without rewriting the record on a read. */
export function refreshRunRecord(run: LeanRun): LeanRun {
  let changed = false;
  let owner = run.owner;
  if (owner !== undefined) {
    const verdict = judgeOwner(owner, selfIdentity());
    const refreshed: RunOwner = {
      host: owner.host,
      pidns: owner.pidns,
      pid: owner.pid,
      startTime: owner.startTime,
      ...(verdict === "foreign" ? {} : { alive: verdict === "alive" }),
    };
    if (JSON.stringify(refreshed) !== JSON.stringify(owner)) changed = true;
    owner = refreshed;
  }
  const steps = run.steps.map((step) => {
    const progress = step.progress === undefined ? undefined : refreshChildFields(step.progress);
    const outcome =
      step.outcome === undefined || step.outcome.child === undefined
        ? step.outcome
        : { ...step.outcome, ...refreshChildFields(step.outcome) };
    if (progress === step.progress && outcome === step.outcome) return step;
    changed = true;
    return {
      ...step,
      ...(progress === undefined ? {} : { progress }),
      ...(outcome === undefined ? {} : { outcome }),
    };
  });
  if (!changed) return run;
  return { ...run, ...(owner === undefined ? {} : { owner }), steps };
}
