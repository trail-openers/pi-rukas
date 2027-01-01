/**
 * lean-direct-proof-clock — the direct-only proof review's stop line, and the arms of its children
 * (#2751).
 *
 * The classic `review` stops 15 minutes short of the handoff allowance (`lean/review-bound.ts`) to keep
 * room for publish, ci and land. On a direct-only run publish is already done and review goes to
 * handback, so this route keeps the allowance alone, plus {@link MIN_DEADLINE_GRACE_MS}: at or under
 * that room `leanStepBound` can no longer place a child's kill before the allowance, and puts it past
 * the deadline instead. The one line is asked before every child and every check run. The step's
 * `minutes` row and the caps master switch act as they do in `stepBound`.
 *
 * A child's bound is a minutes figure whoever set it, so the arms remember a child the DEADLINE's bound
 * ended, and the review's reason names the deadline beside the figure.
 */
import {
  MIN_DEADLINE_GRACE_MS,
  armsStepBudget,
  deadlineTrace,
  stepDispatchArms,
} from "./lean-step-bound.ts";
import { MINUTE_MS, handoffAllowanceMs } from "./lean/deadline.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import { stepBound } from "./lean/review-bound.ts";
import type { BudgetArms, armBudget } from "./lean/step-budget.ts";
import { capsEnabled } from "./spawn-child-bound.ts";

export interface DirectProofClock {
  /** Why no child and no check run may start now, or `undefined`. */
  stopped: () => string | undefined;
  /** One child's arms, from the `review` row and what the deadline leaves now. */
  arm: () => BudgetArms;
  /** `; <the deadline's clause>` once a child ended at the deadline's bound, else `""`. */
  ended: () => string;
  /** The ms left before `stopped` says stop, from the same two levers; infinite with caps off. */
  left: () => number;
}

export function directProofClock(
  ctx: HandlerCtx,
  row: Parameters<typeof armBudget>[0],
): DirectProofClock {
  const minutes = row?.minutes ?? 0;
  let ended = "";
  const stopped = (): string | undefined => {
    const now = ctx.now();
    const { deadlineMs, ...run } = ctx.run;
    const own = stepBound({ ...ctx, run }, minutes, now);
    if (own.live) return own.reason ?? "the review step's clock stopped it";
    const allowance = handoffAllowanceMs();
    if (deadlineMs === undefined || !capsEnabled()) return undefined;
    const left = deadlineMs - now;
    if (left > allowance + MIN_DEADLINE_GRACE_MS) return undefined;
    return `review STEP stopped: cycle deadline left ${String(Math.max(0, Math.floor(left / MINUTE_MS)))} min, inside the ${String(Math.round(allowance / MINUTE_MS))} min handoff allowance and the ${String(MIN_DEADLINE_GRACE_MS / 1_000)} s a child needs (used ${String(own.usedMinutes)})`;
  };
  const left = (): number => {
    if (!capsEnabled()) return Number.POSITIVE_INFINITY;
    const now = ctx.now();
    let at = now;
    for (const step of ctx.steps) if (step.state === "review") at = step.startedAt;
    const own =
      minutes > 0 ? minutes * MINUTE_MS - Math.max(0, now - at) : Number.POSITIVE_INFINITY;
    const { deadlineMs } = ctx.run;
    const room =
      deadlineMs === undefined
        ? Number.POSITIVE_INFINITY
        : deadlineMs - now - handoffAllowanceMs() - MIN_DEADLINE_GRACE_MS;
    return Math.max(0, Math.min(own, room));
  };
  const arm = (): BudgetArms => {
    const levers = stepDispatchArms(ctx, minutes * MINUTE_MS, "review");
    const armed = armsStepBudget(row, levers);
    const boundMs = armed.opts.childBoundMs ?? Number.POSITIVE_INFINITY;
    return {
      ...armed,
      fired: (result) => {
        const fired = armed.fired(result);
        const clause = levers.bound === undefined ? undefined : deadlineTrace(levers.bound);
        // A tighter bound than the deadline's (an operator's knob) is stamped as the one that fired.
        if (
          fired?.limit === "minutes" &&
          clause !== undefined &&
          (result.killBudgetMs ?? boundMs) >= boundMs
        )
          ended = `; ${clause}`;
        return fired;
      },
    };
  };
  return { stopped, arm, ended: () => ended, left };
}
