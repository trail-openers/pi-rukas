/** The direct gate's per-spawn deadline policy, kept outside the size-capped lean tree. */
import type { GateClock } from "./lean-direct-gate-wall.ts";
import type { VerifyExec } from "./lean/verify-types.ts";
import { capsEnabled } from "./spawn-child-bound.ts";
import { leanVerifyDeadlineBoundEnabled } from "./verify-deadline-bound-switch.ts";
import { verifyDeadlineBoundMs, verifyDeadlineExec } from "./verify-deadline-bound.ts";

export interface VerifyDeadlineGateContext {
  run: { deadlineMs?: number };
  now: () => number;
  reserveMs: number;
}

export interface VerifyDeadlineGate {
  exec: VerifyExec;
  throwIfBounded: () => void;
  read: (
    clock: GateClock,
    timeoutMs: number,
  ) => { exec: VerifyExec; left: () => number; bounded: () => number };
}

/** Build the gate's executor and its two clock readers from one run context. */
export function verifyDeadlineGate(
  ctx: VerifyDeadlineGateContext,
  exec: VerifyExec,
): VerifyDeadlineGate {
  const boundCtx = {
    deadlineMs: ctx.run.deadlineMs,
    now: ctx.now,
  };
  const boundedExec = verifyDeadlineExec(boundCtx, exec);
  const live = (): boolean =>
    leanVerifyDeadlineBoundEnabled() && ctx.run.deadlineMs !== undefined && capsEnabled();
  const left = (clock: GateClock): number => {
    const remaining = clock.left();
    if (live() && boundCtx.deadlineMs !== undefined && remaining <= 0)
      verifyDeadlineBoundMs(boundCtx, 1, "verify project command");
    return remaining;
  };
  const bounded = (timeoutMs: number, left: () => number): number =>
    Math.max(1, Math.min(timeoutMs, left()));
  return {
    exec: boundedExec.exec,
    throwIfBounded: boundedExec.throwIfBounded,
    read: (clock, timeoutMs) => ({
      exec: boundedExec.exec,
      left: () => left(clock),
      bounded: () => bounded(timeoutMs, () => left(clock)),
    }),
  };
}

/** Wrap a gate implementation without adding orchestration to its size-capped module. */
export function withVerifyDeadlineGate<
  C extends VerifyDeadlineGateContext,
  D extends { exec: VerifyExec },
  R,
>(
  inner: (ctx: C, deps: D & { deadlineGate: VerifyDeadlineGate }) => Promise<R>,
): (ctx: C, deps: D) => Promise<R> {
  return async (ctx, deps) => {
    const gate = verifyDeadlineGate(ctx, deps.exec);
    try {
      const result = await inner(ctx, { ...deps, deadlineGate: gate });
      gate.throwIfBounded();
      return result;
    } catch (err) {
      gate.throwIfBounded();
      throw err;
    }
  };
}
