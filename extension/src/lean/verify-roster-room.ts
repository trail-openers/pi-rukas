import type { VerifyExec } from "./verify-types.ts";

/** The optional direct-gate room policy shared by the roster's base-leg checks. */
export interface RosterRoomOpts {
  /** The gate's remaining room, re-read before every base operation. */
  remainingMs?: () => number;
  baseLegsSkipped?: () => boolean;
  baseSkipReason?: string;
}

/** Read the policy once for the roster's early and later base-leg decisions. */
export function rosterRoom(opts: RosterRoomOpts): { skip: boolean; reason: string } {
  return {
    skip: opts.baseLegsSkipped?.() === true,
    reason: opts.baseSkipReason ?? "base legs skipped to preserve the review reserve",
  };
}

/** The current operation bound, without letting a stale timeout outlive the gate's room. */
export function rosterRoomMs(opts: RosterRoomOpts, timeoutMs: number): number {
  const left = opts.remainingMs?.();
  return left === undefined ? timeoutMs : Math.max(0, Math.floor(Math.min(timeoutMs, left)));
}

/** Why a base operation must not start now, or undefined when it has room. */
export function rosterRoomRefusal(
  opts: RosterRoomOpts,
  timeoutMs: number,
  action: string,
): string | undefined {
  const room = rosterRoom(opts);
  if (room.skip) return room.reason;
  return rosterRoomMs(opts, timeoutMs) < 1 ? `no time left to ${action}` : undefined;
}

/**
 * Clamp every executor call to the room left at THAT call, and stop if the policy changes while a
 * checkout or provisioning sequence is in progress. Calls that had no timeout keep theirs unless a
 * remaining-time callback is supplied; the no-hook baseline path relies on that distinction.
 * Cleanup is the exception: it remains time-clamped but does not refuse on the skip policy, so a
 * refused base leg does not leave its disposable checkout registered.
 */
export function rosterBoundedExec(
  exec: VerifyExec,
  opts: RosterRoomOpts,
  cleanup = false,
): VerifyExec {
  return (cmd, execOpts) => {
    const room = cleanup ? undefined : rosterRoom(opts);
    if (room?.skip === true)
      return Promise.reject(new Error(`${room.reason}; ${cmd} was not started`));
    const requested = execOpts?.timeout;
    const remaining = opts.remainingMs;
    let timeout =
      requested === undefined && remaining === undefined
        ? undefined
        : rosterRoomMs(opts, requested ?? Number.POSITIVE_INFINITY);
    if (timeout !== undefined && timeout < 1) {
      if (!cleanup)
        return Promise.reject(
          Object.assign(new Error(`base operation deadline exceeded: ${cmd}`), {
            code: null,
            timedOutKill: true,
            stdout: "",
            stderr: "",
          }),
        );
      timeout = 1;
    }
    return exec(cmd, {
      ...execOpts,
      ...(timeout === undefined || !Number.isFinite(timeout) ? {} : { timeout }),
    });
  };
}
