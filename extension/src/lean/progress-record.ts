/**
 * Durable owner and child facts for a lean run.
 *
 * The step log is the host's read-only surface, including when the dispatch deck is quiet. A child
 * record is written at dispatch and turn boundaries; a read refreshes only liveness that a recorded
 * process identity can prove. Unknown is not presented as either live or dead.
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

type ChildFields = { child?: ChildProgressRecord; noChildSince?: number };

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
    // An ended record can predate the childless timestamp. Do not hide the duration merely because
    // the writer persisted `alive: false` without adding the companion field.
    return fields.noChildSince === undefined
      ? { ...fields, noChildSince: child.lastActivityAt }
      : fields;
  }
  if (child.alive !== true) {
    // Unknown is not evidence that the step has been childless. In particular, a foreign or
    // incomplete process identity must not acquire a death timestamp on a read.
    return withoutChildlessTime(fields);
  }
  // A dispatch seam without a pid (notably a test stub) has no process to probe. Its end callback
  // remains the authority; do not turn missing identity into a false death verdict.
  if (child.pid === undefined)
    return fields.noChildSince === undefined ? fields : withoutChildlessTime(fields);
  const complete =
    child.host !== undefined &&
    child.pidns !== undefined &&
    child.startTime !== undefined &&
    child.startTime !== "-";
  if (!complete) return withoutChildlessTime({ ...fields, child: { ...child, alive: undefined } });
  const self = selfIdentity();
  const identity: OwnerIdentity = {
    host: child.host as string,
    pidns: child.pidns as string,
    pid: child.pid,
    startTime: child.startTime as string,
  };
  const verdict = judgeOwner(identity, self);
  if (verdict === "foreign")
    return withoutChildlessTime({ ...fields, child: { ...child, alive: undefined } });
  if (verdict === "dead" || !processAliveAndNotZombie(child.pid)) {
    return {
      ...fields,
      child: { ...child, alive: false },
      noChildSince: fields.noChildSince ?? child.lastActivityAt,
    };
  }
  return withoutChildlessTime({ ...fields, child: { ...child, alive: true } });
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
): void {
  if (state !== "direct") return;
  const step = run.steps.find((s) => s.key === key);
  const child = step?.progress?.child;
  if (child?.alive === false && step?.progress?.noChildSince === undefined) {
    noteProgress({ noChildSince: child.lastActivityAt });
    return;
  }
  if (child?.alive !== true) return;
  if (child.pid !== undefined) {
    // A recorded process identity must be re-probed before resume or settlement calls it dead.
    // A still-live child stays live; a foreign or unreadable identity stays unknown; only a proved
    // death gets a childless timestamp.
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
  noteProgress({ child: { ...child, alive: false }, noChildSince: now() });
}

/** The mutable progress writes belonging to one engine step. */
export interface StepProgress {
  readonly current: LeanRun;
  noteProgress(fields: Partial<Outcome>): void;
  registerProgressClose(close: () => void | Promise<void>): void;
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
  const closers = new Set<() => void | Promise<void>>();
  let closePromise: Promise<void> | undefined;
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
  const registerProgressClose = (close: () => void | Promise<void>): void => {
    if (!accepting) void close();
    else closers.add(close);
  };
  const close = (): Promise<void> => {
    if (!accepting) return Promise.resolve();
    if (closePromise !== undefined) return closePromise;
    closePromise = (async () => {
      try {
        closePending();
      } finally {
        // Closers publish the final child state through noteProgress. Keep writes enabled until
        // they have finished; accepting=false is what makes late callbacks inert afterwards.
        await Promise.allSettled([...closers].map((close) => close()));
        accepting = false;
        closers.clear();
      }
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

/** Refresh owner and child liveness without rewriting the record on a read. */
export function refreshRunRecord(run: LeanRun): LeanRun {
  let changed = false;
  let owner = run.owner;
  if (owner !== undefined) {
    const verdict = judgeOwner(owner, selfIdentity());
    const alive =
      verdict === "foreign"
        ? undefined
        : verdict === "alive" && processAliveAndNotZombie(owner.pid);
    const refreshed: RunOwner = {
      host: owner.host,
      pidns: owner.pidns,
      pid: owner.pid,
      startTime: owner.startTime,
      ...(alive === undefined ? {} : { alive }),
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
