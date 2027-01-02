/**
 * Per-spawn deadline bounds for project verify commands.
 *
 * The engine checks its deadline only between steps. This wrapper is the verify side of that rule:
 * it reads the run's deadline and the handoff allowance again for every project command, and never
 * changes the options of a short git/canary/report read. The direct gate supplies the executor only
 * to project-command legs; its canary keeps the original executor.
 */
import { clampToCycleDeadline, handoffAllowanceMs } from "./lean/deadline.ts";
import { wasKilled } from "./lean/specify-proof.ts";
import { VerifyInfraError } from "./lean/verify-types.ts";
import type { VerifyExec } from "./lean/verify-types.ts";
import { capsEnabled } from "./spawn-child-bound.ts";
import { traceWarn } from "./trace.ts";
import { leanVerifyDeadlineBoundEnabled } from "./verify-deadline-bound-switch.ts";

/** The stable prefix carried by a deadline-bound error into the step's `outcome.message`. */
export const VERIFY_DEADLINE_BOUND_REASON = "verify deadline bound";

export interface VerifyDeadlineContext {
  deadlineMs?: number;
  now: () => number;
}

export interface VerifyDeadlineBound {
  timeoutMs: number;
  /** The cycle bound before the caller's existing timeout is applied. */
  availableMs?: number;
  clamped: boolean;
  inert?: "switch" | "deadline" | "caps";
}

function marked(err: VerifyInfraError, message: string): VerifyInfraError {
  return Object.assign(new VerifyInfraError(message, err.kind), {
    deadlineBound: true,
    // Classifiers must not turn a refusal into a red while the caller collects the named error.
    code: "ENOENT",
  });
}

/** Whether an error was produced by this bound rather than by the project command itself. */
export function isVerifyDeadlineBoundError(err: unknown): boolean {
  return (err as { deadlineBound?: unknown })?.deadlineBound === true;
}

/** Clamp one existing timeout, or return it unchanged with the reason the lever is inert. */
export function verifyDeadlineBoundMs(
  ctx: VerifyDeadlineContext,
  full: number,
  what: string,
): VerifyDeadlineBound {
  if (!leanVerifyDeadlineBoundEnabled())
    return { timeoutMs: full, clamped: false, inert: "switch" };
  if (ctx.deadlineMs === undefined) return { timeoutMs: full, clamped: false, inert: "deadline" };
  if (!capsEnabled()) return { timeoutMs: full, clamped: false, inert: "caps" };
  try {
    const availableMs = clampToCycleDeadline(
      ctx.deadlineMs,
      ctx.now(),
      Number.POSITIVE_INFINITY,
      what,
    );
    const timeoutMs = Math.min(full > 0 ? full : Number.POSITIVE_INFINITY, availableMs);
    return { timeoutMs, availableMs, clamped: full <= 0 || timeoutMs < full };
  } catch (err) {
    if (err instanceof VerifyInfraError)
      throw marked(err, `${VERIFY_DEADLINE_BOUND_REASON}: ${err.message}`);
    throw err;
  }
}

/** Remaining time for a caller-side preflight, with the same late-start refusal as a spawn. */
export function verifyDeadlineRemainingMs(
  ctx: VerifyDeadlineContext,
  full: number,
  what = "verify project command",
): number {
  if (ctx.deadlineMs === undefined) return full;
  const left = Math.max(0, Math.floor(ctx.deadlineMs - ctx.now() - handoffAllowanceMs()));
  if (left > 0 || !leanVerifyDeadlineBoundEnabled() || !capsEnabled()) return left;
  return verifyDeadlineBoundMs(ctx, 1, what).timeoutMs;
}

export interface VerifyDeadlineExec {
  exec: VerifyExec;
  /** Re-throw the named bound error after a classifier has had a chance to clean up. */
  throwIfBounded: () => void;
}

type ExecOptions = Parameters<VerifyExec>[1];
type ProjectOptions = { killGroup?: boolean; timeout?: number; argv?: unknown };

/**
 * Wrap only project spawns (`killGroup` with a wall clock). Off and inert arms call the original
 * executor with the original options object, which is the byte-identical pre-change arm.
 */
export function verifyDeadlineExec(
  ctx: VerifyDeadlineContext,
  exec: VerifyExec,
): VerifyDeadlineExec {
  let pending: VerifyInfraError | undefined;
  let disclosed = "";
  const throwIfBounded = (): void => {
    if (pending !== undefined) throw pending;
  };
  const wrapped = (async (cmd: string, opts?: ExecOptions) => {
    const options = opts as ProjectOptions | undefined;
    if (options?.killGroup !== true || typeof options.timeout !== "number")
      return await exec(cmd, opts);
    throwIfBounded();
    let bound: VerifyDeadlineBound;
    try {
      bound = verifyDeadlineBoundMs(ctx, options.timeout, "verify project command");
    } catch (err) {
      if (isVerifyDeadlineBoundError(err)) pending = err as VerifyInfraError;
      throw err;
    }
    if (bound.inert !== undefined) {
      if (bound.inert === "deadline" || bound.inert === "caps") {
        const why =
          bound.inert === "deadline" ? "no cycle deadline" : "PI_ENSEMBLE_DISPATCH_CAPS=0";
        if (disclosed !== why) {
          traceWarn(`lean verify deadline bound is inert: ${why}`);
          disclosed = why;
        }
      }
      return await exec(cmd, opts);
    }
    const atCycleBound =
      bound.availableMs !== undefined &&
      bound.availableMs <= (options.timeout > 0 ? options.timeout : Number.POSITIVE_INFINITY) &&
      bound.timeoutMs === bound.availableMs;
    try {
      const ran = await exec(
        cmd,
        bound.timeoutMs === options.timeout
          ? opts
          : ({ ...opts, timeout: bound.timeoutMs } as ExecOptions),
      );
      if (wasKilled(ran)) throw ran;
      return ran;
    } catch (err) {
      if (!atCycleBound || !wasKilled(err)) throw err;
      const e = err as {
        killed?: unknown;
        timedOutKill?: unknown;
        aborted?: unknown;
        overflow?: unknown;
        code?: unknown;
        signal?: unknown;
        stdout?: unknown;
        stderr?: unknown;
      };
      if (
        e.aborted === true ||
        e.overflow !== undefined ||
        (e.killed !== true && e.timedOutKill !== true)
      )
        throw err;
      pending = Object.assign(
        new VerifyInfraError(
          `${VERIFY_DEADLINE_BOUND_REASON}: verify command timed out at ${String(bound.timeoutMs)}ms: ${cmd}`,
          "killed",
        ),
        {
          deadlineBound: true,
          killed: true,
          timedOutKill: true,
          code: e.code,
          signal: e.signal,
          stdout: e.stdout,
          stderr: e.stderr,
        },
      );
      throw pending;
    }
  }) as VerifyExec;
  return { exec: wrapped, throwIfBounded };
}
