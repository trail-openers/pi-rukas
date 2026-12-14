/**
 * lean-direct-proof-bound — the bound facts a direct proof review records when one of
 * its children was ended while it was working (#2943).
 *
 * The step used to say only that a ceiling had been exceeded —
 * `review stopped: minutes budget 45 exceeded (used 46)` — which tells an operator
 * nothing they can act on: not which bound fired, not what the child cost, not what
 * it was doing when it died. The clause names those, in `key=value` tokens beside the
 * counters the record already carried, so a bench can split them and an operator can
 * retune the knob that fired.
 *
 * The clause is APPENDED to the step's budget sentence rather than replacing it, so
 * the step's own reading of its levers still reads as it did, and it appears ONLY when
 * a bound actually ended the child — a child the step stopped with no bound of its own
 * records nothing new, which is the normal case and the honest answer "no bound cut
 * this review".
 *
 * The last message is the child's own prose: clipped, and run through
 * `neutraliseEvidence` like every other agent-authored field this repository stores or
 * posts. Nothing parses it.
 */

import { neutraliseEvidence } from "./comment-evidence.ts";
import { budgetSentence } from "./lean/step-budget.ts";
import type { BudgetFired } from "./lean/step-budget.ts";
import { REPEAT_BOUND_NAME } from "./review-repeat-detector.ts";
import type { DispatchResult } from "./types.ts";

/** How much of the child's last message the record carries. Display text for the
 *  operator, and the record's reason line is bounded overall. */
export const BOUND_LAST_MESSAGE_MAX = 200;

/** The `key=value` clause, or `undefined` when no bound ended this child. */
export function boundClause(result: DispatchResult): string | undefined {
  const b = result.boundedPartial;
  if (b === undefined) return undefined;
  const parts = [
    // #2969 — the bound spelled as prose as well as a token: a reader of the step's reason
    // has to be able to tell WHICH bound ended this child, and a bench splits the tokens.
    // The steered-then-ended clause belongs to the REPEAT bound ALONE: it is the only bound
    // whose escalation steers before it ends (`review-repeat-detector.ts`), and saying it of
    // `inactivity` or `token-budget` tells the operator an ask landed that never did. The
    // `key=value` tokens are every bound's own disclosure and stay as they were.
    b.bound === REPEAT_BOUND_NAME
      ? `the reviewer was ended by its ${b.bound} bound (steered once, then ended)`
      : `the reviewer was ended by its ${b.bound} bound`,
    `bound=${b.bound}`,
    `turns=${String(result.usage?.turns ?? 0)}`,
    `tokens=${String(tokenTotal(result.usage))}`,
  ];
  if (b.budgetMs !== undefined && b.budgetMs > 0) parts.push(`boundMs=${String(b.budgetMs)}`);
  if (b.budgetTokens !== undefined && b.budgetTokens > 0)
    parts.push(`boundTokens=${String(b.budgetTokens)}`);
  if (b.unchangedTurns !== undefined) parts.push(`unchangedTurns=${String(b.unchangedTurns)}`);
  const said = b.lastMessage?.trim();
  if (said !== undefined && said !== "")
    parts.push(`said="${neutraliseEvidence(said.slice(0, BOUND_LAST_MESSAGE_MAX))}"`);
  return parts.join(" ");
}

/**
 * Why this child FAILED, or `undefined` when it did not — the proof review's two failure guards in
 * one reader, so the bound-end arm and the guard below cannot drift about what a failed child is.
 *
 * A child the reviewers' bounds ended WHILE IT WORKED is not a failure: the repeat bound sets no
 * `killCause` and leaves `ok` alone (`spawn-repeat-bound.ts`), which is exactly why the step needs a
 * bound-end arm at all. A run bound (`inactivity`, `child-bound`, …) is the other shape: its end IS
 * a kill, so `failedByKill` set `killCause` and collapsed `ok`, and the child keeps its
 * `boundedPartial` record alongside the failure (`applyRunBoundPartial`) — the step reads that
 * record, so the kill is attributed to what ended the child, never read as the plain success a
 * fabricated `ok:true` row would have described (#3017 AC2). When a bound record and a failure flag
 * are together, the failure is the louder fact and the bound rides the reason beside it — an errored
 * child is never a review
 * that returned.
 */
export function failedChild(
  result: DispatchResult,
  boundEnd: string | undefined,
): string | undefined {
  if (result.ok && result.killCause === undefined && result.errorStop === undefined)
    return undefined;
  const why = result.killCause ?? result.errorStop ?? `exit ${String(result.exitCode)}`;
  return `the proof reviewer failed (${why})${boundEnd === undefined ? "" : `; ${boundEnd}`}`;
}

/** The child's cumulative tokens, in the one shape `DispatchUsage` reports them. */
function tokenTotal(usage: DispatchResult["usage"]): number {
  if (usage === undefined) return 0;
  return usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

/**
 * The reason line for a review child stopped at its budget: the step's own sentence,
 * with the bound's facts appended when a bound ended the child. A child the step's
 * clock stopped with no bound record of its own keeps the sentence alone, unchanged.
 */
export function budgetStopped(result: DispatchResult, fired: BudgetFired): string {
  const sentence = budgetSentence("review", fired);
  const clause = boundClause(result);
  return clause === undefined ? sentence : `${sentence}; ${clause}`;
}
