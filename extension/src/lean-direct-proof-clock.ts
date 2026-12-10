import {
  FIX_WAVE_SHARE_DEFAULT,
  REVIEWER_SHARE_DEFAULT,
  applyShare,
  reviewShare,
  shareRow,
} from "./lean-review-share.ts";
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
  /** One child's arms, from the `review` row and what the deadline leaves now.
   *  `which` names the seat and decides the share: the reviewer and the fix wave run on the SAME step
   *  row, and each used to be armed with all of it (#2943). */
  arm: (which?: "reviewer" | "fix") => BudgetArms;
  /** `; <the deadline's clause>` once a child ended at the deadline's bound, else `""`. */
  ended: () => string;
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
  const arm = (which: "reviewer" | "fix" = "reviewer"): BudgetArms => {
    // #2943 — the seat decides its share BEFORE the arms are built, so the `fired` judgement and the
    // child's opts both derive from the shared row and cannot disagree about what this child was
    // allowed. Read per call like every other arm here: the knobs are read at dispatch, not cached.
    // The reviewer and the fix wave run on the SAME step row, and each used to be armed with all of
    // it; the two shares are complements, so the two seats cannot each spend the whole thing.
    const share = seatShare(which);
    const levers = stepDispatchArms(ctx, minutes * MINUTE_MS, "review");
    const armed = applyShare(armsStepBudget(shareRow(row, share), levers), share);
    // `applyShare` also shortens the deadline-derived `childBoundMs` that `stepDispatchArms` placed,
    // which `shareRow` alone cannot reach.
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
  return { stopped, arm, ended: () => ended };
}

/** `send`, its arguments untouched, unless the stop is past as it is called: then a throw naming it. */
export function unlessStopped<A extends unknown[], R>(
  stopped: DirectProofClock["stopped"],
  send: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return async (...args) => {
    const late = stopped();
    if (late !== undefined) throw new Error(late);
    return send(...args);
  };
}

/**
 * One seat's share of the step row, read from its own knob.
 *
 * The reviewer is the seat this issue is about, and its default is
 * {@link REVIEWER_SHARE_DEFAULT}; the fix wave that runs after it on the same row
 * is the remainder by default, so a step row funds one review and one fix pass
 * rather than two whole ones. An operator's `0` / `1` / garbage on either knob is
 * that seat's opt-out — it keeps the full row exactly as it did before the knob
 * existed — and is not clamped to the neighbouring seat's figure.
 */
function seatShare(which: "reviewer" | "fix"): number {
  const knob =
    which === "reviewer"
      ? "PI_ENSEMBLE_REVIEWER_BUDGET_SHARE"
      : "PI_ENSEMBLE_FIX_WAVE_BUDGET_SHARE";
  return reviewShare(
    process.env[knob],
    which === "reviewer" ? REVIEWER_SHARE_DEFAULT : FIX_WAVE_SHARE_DEFAULT,
    knob,
  );
}
