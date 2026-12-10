/**
 * lean-review-share — the per-reviewer share of the review step's budget (#2943).
 *
 * A reviewer child was armed with the WHOLE step row: the same turn ceiling, minutes bound and token
 * ceiling the step itself is judged by, for the reviewer AND for every fixer in the wave after it. So a
 * wandering reviewer was never told how long it may take — the only bound it carried was the step's,
 * which is the room for the review *and* the fix wave *and* the checks, and a child that spends it is
 * stopped by the step rather than bounded as a child. The measured case: a reviewer ran 212 turns and
 * 40M tokens and nothing bounded it, because nothing owned a reviewer-sized number.
 *
 * This module divides the row. A share is a fraction of the step's own ceilings and only ever shortens
 * them, so a row already tighter than a share stays the child's bound. The reviewer takes
 * {@link REVIEWER_SHARE_DEFAULT} of the step and the fix wave — which runs after the review on the same
 * row — takes the rest, so the two seats cannot each spend the whole thing. A fraction outside `(0, 1)`
 * is the operator's opt-out: the child keeps the full row exactly as before, which is what the knobs'
 * absence means for every other review knob.
 *
 * The token ceiling is shared like the other two. The measured case is the reason: a lean proof
 * reviewer ran 380 turns and 59 M cached tokens and exhausted the run's WHOLE token budget while
 * filing zero findings, because the ceiling it was armed with was the step's and the step's is the
 * run's. A share of it is not a new number somebody has to calibrate — it is the row the operator
 * already set, divided between the two seats that spend it. Nor is anything clamped against the
 * deadline here: the caller places a child's kill inside the handoff allowance with its own arithmetic
 * (`lean-step-bound.ts`), and a second clamp would silently outrank that placement.
 */
import type { Budget } from "./lean/config.ts";
import type { BudgetArms } from "./lean/step-budget.ts";
import { traceWarn } from "./trace.ts";

/**
 * The fraction of the review step's budget the REVIEWER child is allowed — the seat that reads the diff
 * and signs the verdict, which is the child this issue is about. Its sibling is the fix wave's, and the
 * two are read together: {@link FIX_WAVE_SHARE_DEFAULT} is `1 − 0.6`, so the wave is left the remainder
 * rather than given a fresh whole.
 */
export const REVIEWER_SHARE_DEFAULT = 0.6;
/** The fix wave's share of the same step row — the remainder, by default. */
export const FIX_WAVE_SHARE_DEFAULT = 0.4;

/**
 * One operator knob as a share: a fraction in `(0, 1)`, else `0` meaning **no share at all** — the child
 * keeps the whole row, as it did before this knob existed.
 *
 * `0`, `1` and anything above are opt-outs rather than clamped to the nearest end, because a 1.4 share
 * of a step row is not a bound anybody meant, and `1` says "give the child everything" in the operator's
 * own words. Garbage is traced by name and means the same opt-out: an unreadable knob must never arm a
 * child with `NaN`, which every comparison downstream would then pass.
 */
export function reviewShare(raw: string | undefined, fallback: number, knob: string): number {
  const text = raw?.trim() ?? "";
  if (text === "") return fallback;
  const n = Number(text);
  if (Number.isFinite(n) && n > 0 && n < 1) return n;
  if (!Number.isFinite(n)) {
    traceWarn(`${knob}="${raw}" is not a number — the child keeps the whole step budget`);
  }
  return 0;
}

/**
 * The arms of one child, narrowed to its share. The turn ceiling and the minutes bound scale; a
 * `childBoundMs` of `Infinity` is "no bound" and stays exactly that (the identity is stated so the next
 * reader does not "fix" it), and a missing or non-positive turn ceiling is left alone rather than
 * invented. The `fired` judgement is the CALLER's to re-derive from {@link shareRow} — it is not
 * rewritten here, because a folded judgement that disagreed with the arms is the bug this avoids.
 */
export function applyShare(arms: BudgetArms, share: number): BudgetArms {
  const scaled = scaleBudget(arms.opts, share);
  return Object.keys(scaled).length === 0 ? arms : { ...arms, opts: { ...arms.opts, ...scaled } };
}

/** The row a child is armed from, with the same share applied — so the arms and the judgement the
 *  caller folds from that row agree about what the child was allowed. */
export function shareRow(row: Budget | undefined, share: number): Budget | undefined {
  if (row === undefined) return undefined;
  const scaled = scaleBudget(row, share);
  return Object.keys(scaled).length === 0 ? row : { ...row, ...scaled };
}

/**
 * The MINUTE ceiling one seat of a shared step row may spend, for a caller that has
 * no row to divide — a bound that comes from an operator knob rather than from the
 * step's own configuration.
 *
 * It exists so the one arithmetic (round down, never below a minute) has a single
 * owner. A caller that HAS a row divides that row with {@link shareRow} and arms
 * from the result; it does not scale an already-armed figure on top, which is how a
 * child ends up bounded at a minute nobody granted.
 */
export function shareMinutes(ms: number, share: number): number {
  if (share <= 0 || share >= 1) return ms;
  return Math.max(1, Math.floor(ms * share));
}

/** The shared arithmetic: scale the turn, token and minute levers of a row or an arms object. Only
 *  present, positive levers are touched, and a scaled minute never rounds below one. */
function scaleBudget(
  b: { turns?: number; budgetTurns?: number; tokens?: number; minutes?: number },
  share: number,
) {
  const out: { budgetTurns?: number; turns?: number; tokens?: number; minutes?: number } = {};
  if (share <= 0 || share >= 1) return out;
  const turns = b.budgetTurns ?? b.turns;
  if (turns !== undefined && turns > 0) {
    const scaled = Math.max(1, Math.floor(turns * share));
    if (b.budgetTurns !== undefined) out.budgetTurns = scaled;
    else out.turns = scaled;
  }
  // A token ceiling is a ceiling, not an estimate: `0` is every role's shipped "no budget" (#952) and
  // is left alone rather than scaled into a bound nobody configured.
  if (b.tokens !== undefined && b.tokens > 0)
    out.tokens = Math.max(1, Math.floor(b.tokens * share));
  // A minute bound is never scaled below the minute it already is, and a bound of 1
  // is the floor: a seat whose share would round it to zero keeps the whole figure
  // rather than being bounded at a minute nobody configured.
  if (b.minutes !== undefined && b.minutes > 0)
    out.minutes = Math.max(1, Math.floor(b.minutes * share));
  return out;
}
