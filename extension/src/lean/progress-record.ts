/** Durable owner and child facts for a lean run.
 *
 * The step log is the host's read-only surface, including when the dispatch deck is quiet. A child
 * record is written at dispatch and turn boundaries; a read refreshes only liveness that a recorded
 * process identity can prove. Unknown is not presented as either live or dead.
 */
import { readFileSync } from "node:fs";
import {
  NO_ID_FIELD,
  type OwnerIdentity,
  judgeOwner,
  processAlive,
  selfIdentity,
  validHost,
} from "../process-liveness.ts";
import { isLine, isMeasure } from "./state-dispatches.ts";
import type { LeanRun } from "./state.ts";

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

function isPid(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function validNamespace(value: unknown): boolean {
  return typeof value === "string" && (/^\d+$/.test(value) || value === NO_ID_FIELD);
}

function validStartTime(value: unknown): boolean {
  return typeof value === "string" && (/^\d+$/.test(value) || value === NO_ID_FIELD);
}

/** Why a child progress value is not a durable record, or `undefined`. */
export function childProgressProblem(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome child must be an object";
  const child = value as Record<string, unknown>;
  if (!isLine(child.role, 100))
    return "outcome child.role must be a printable single line of at most 100 characters";
  if (!isMeasure(child.startedAt) || !isMeasure(child.lastActivityAt))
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
  return isMeasure(value) ? undefined : "outcome noChildSince must be a non-negative finite time";
}

export function noChildSinceField(value: unknown): { noChildSince?: number } {
  return noChildSinceProblem(value) === undefined && isMeasure(value)
    ? { noChildSince: value }
    : {};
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

function identityOf(child: ChildProgressRecord): OwnerIdentity | undefined {
  if (
    child.pid === undefined ||
    child.host === undefined ||
    child.pidns === undefined ||
    child.startTime === undefined
  )
    return undefined;
  return { host: child.host, pidns: child.pidns, pid: child.pid, startTime: child.startTime };
}

/** A zombie is not a live child even though kill(pid, 0) reaches it. */
function notZombie(pid: number): boolean | undefined {
  if (!processAlive(pid)) return false;
  if (process.platform !== "linux") return true;
  try {
    const raw = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
    const close = raw.lastIndexOf(")");
    if (close < 0) return undefined;
    const state = raw
      .slice(close + 1)
      .trim()
      .split(/\s+/)[0];
    return state === undefined || state === "" ? undefined : state !== "Z";
  } catch {
    return undefined;
  }
}

/** Refresh one child without turning an inconclusive probe into a death claim. */
function refreshChild(
  child: ChildProgressRecord,
  ownerAlive: boolean | undefined,
): ChildProgressRecord {
  if (child.alive !== true) return child;
  const identity = identityOf(child);
  if (identity === undefined) {
    if (ownerAlive === false) return { ...child, alive: false };
    // A persisted pid-less row cannot prove its child is still running. In particular, an unknown
    // or foreign owner must not turn an old row into a positive liveness claim.
    return { ...child, alive: undefined };
  }
  const self = selfIdentity();
  const verdict = judgeOwner(identity, self);
  if (verdict === "foreign") return { ...child, alive: undefined };
  if (verdict === "dead") return { ...child, alive: false };
  // An unreadable start time cannot distinguish a live process from a recycled pid.
  if (identity.startTime === NO_ID_FIELD || self.startTime === NO_ID_FIELD)
    return { ...child, alive: undefined };
  const alive = notZombie(identity.pid);
  return { ...child, alive: alive === false ? false : alive === undefined ? undefined : true };
}

function refreshFields<T extends ChildFields>(
  input: T | undefined,
  ownerAlive: boolean | undefined,
  terminal: boolean,
): T | undefined {
  if (input === undefined) return undefined;
  const fields: T = { ...input };
  if (fields.child !== undefined) fields.child = refreshChild(fields.child, ownerAlive);
  if (fields.liveChild !== undefined) fields.liveChild = refreshChild(fields.liveChild, ownerAlive);

  if (terminal) {
    if (fields.child !== undefined) fields.child = { ...fields.child, alive: false };
    fields.liveChild = undefined;
  } else if (ownerAlive === false) {
    // A dead engine cannot make a pid-less child look alive. A child with its own complete identity
    // is still allowed to be proven alive independently.
    if (fields.child?.alive === true && identityOf(fields.child) === undefined)
      fields.child = { ...fields.child, alive: false };
    if (fields.liveChild?.alive === true && identityOf(fields.liveChild) === undefined)
      fields.liveChild = undefined;
  }

  const lastActivityAt =
    fields.child === undefined
      ? fields.liveChild?.lastActivityAt
      : fields.liveChild === undefined
        ? fields.child.lastActivityAt
        : Math.max(fields.child.lastActivityAt, fields.liveChild.lastActivityAt);
  if (fields.liveChild !== undefined && fields.liveChild.alive !== true)
    fields.liveChild = undefined;
  const live = fields.child?.alive === true || fields.liveChild?.alive === true;
  const unknown =
    (fields.child !== undefined && fields.child.alive === undefined) ||
    (fields.liveChild !== undefined && fields.liveChild.alive === undefined);
  if (unknown) {
    // An inconclusive probe is not evidence that the step has had no child.
    fields.noChildSince = undefined;
  } else if (terminal || !live) {
    if (fields.noChildSince === undefined) {
      if (lastActivityAt !== undefined) fields.noChildSince = lastActivityAt;
    }
  } else {
    fields.noChildSince = undefined;
  }
  return fields;
}

/** Mark an open direct step's children ended before a cut or terminal record is saved. */
export function invalidateStepProgress(run: LeanRun, key: string, at: number): LeanRun {
  return {
    ...run,
    steps: run.steps.map((step) => {
      if (step.key !== key || step.state !== "direct") return step;
      const progress = step.progress;
      if (progress === undefined) return step;
      const hadLive = progress.child?.alive === true || progress.liveChild?.alive === true;
      const lastActivityAt =
        progress.child === undefined
          ? progress.liveChild?.lastActivityAt
          : progress.liveChild === undefined
            ? progress.child.lastActivityAt
            : Math.max(progress.child.lastActivityAt, progress.liveChild.lastActivityAt);
      const child =
        progress.child === undefined
          ? undefined
          : {
              ...progress.child,
              ...(progress.child.alive === true ? { lastActivityAt: at } : {}),
              alive: false,
            };
      return {
        ...step,
        progress: {
          ...progress,
          ...(child === undefined ? {} : { child }),
          liveChild: undefined,
          noChildSince: hadLive ? at : (progress.noChildSince ?? lastActivityAt ?? at),
        },
      };
    }),
  };
}

/** Refresh owner and child liveness; callers may persist the returned record when it changed. */
export function refreshRunRecord(run: LeanRun): LeanRun {
  const terminal =
    run.result !== undefined ||
    run.state === "landed" ||
    run.state === "handed-back" ||
    run.state === "not-ready";
  let owner = terminal ? undefined : run.owner;
  if (owner !== undefined) {
    const verdict = judgeOwner(owner, selfIdentity());
    const alive =
      verdict === "foreign"
        ? undefined
        : verdict === "dead"
          ? false
          : owner.startTime === NO_ID_FIELD || selfIdentity().startTime === NO_ID_FIELD
            ? undefined
            : notZombie(owner.pid);
    owner = {
      host: owner.host,
      pidns: owner.pidns,
      pid: owner.pid,
      startTime: owner.startTime,
      ...(alive === undefined ? {} : { alive }),
    };
  }
  const steps = run.steps.map((step) => {
    const ended = step.endedAt !== undefined || step.outcome !== undefined;
    const progress = refreshFields(step.progress, owner?.alive, terminal || ended);
    const outcome =
      step.outcome === undefined
        ? undefined
        : refreshFields(step.outcome, owner?.alive, terminal || ended);
    return {
      ...step,
      ...(progress === undefined ? {} : { progress }),
      ...(outcome === undefined ? {} : { outcome }),
    };
  });
  const refreshed = { ...run, owner, steps };
  return JSON.stringify(refreshed) === JSON.stringify(run) ? run : refreshed;
}
