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

import { budgetPacePoint } from "./budget-progress.ts";
import { neutraliseEvidence } from "./comment-evidence.ts";
import { budgetSentence } from "./lean/step-budget.ts";
import type { BudgetFired } from "./lean/step-budget.ts";
import { REPEAT_BOUND_NAME } from "./review-repeat-detector.ts";
import { redactSecrets } from "./secret-patterns.ts";
import type { DispatchResult } from "./types.ts";

/** How much of the child's last message the record carries. Display text for the
 *  operator, and the record's reason line is bounded overall. */
export const BOUND_LAST_MESSAGE_MAX = 200;

/** The `key=value` clause, or `undefined` when no bound ended this child. */
export function boundClause(result: DispatchResult, includePace = true): string | undefined {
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
    // The BOUND's own counters — the numbers the supervisor held when it ended the child
    // (`applyRunBoundPartial` stamps them from its `usage()`), not the dispatch's reported totals:
    // a killed child's `usage` is whatever the replay carried, and the reason has to say what the
    // bound counted. A bench splits the tokens.
    `turns=${String(b.turns)}`,
    `tokens=${String(b.tokens)}`,
  ];
  if (b.budgetMs !== undefined && b.budgetMs > 0) parts.push(`boundMs=${String(b.budgetMs)}`);
  if (b.budgetTokens !== undefined && b.budgetTokens > 0)
    parts.push(`boundTokens=${String(b.budgetTokens)}`);
  const pace =
    includePace && b.bound === "token-budget"
      ? budgetPacePoint(b.tokens, b.budgetTokens)
      : undefined;
  if (pace !== undefined) parts.push(`pace=${pace}`);
  if (b.unchangedTurns !== undefined) parts.push(`unchangedTurns=${String(b.unchangedTurns)}`);
  const said = b.lastMessage?.trim();
  if (said !== undefined && said !== "")
    parts.push(
      `said="${neutraliseEvidence(redactSecrets(said).text.slice(0, BOUND_LAST_MESSAGE_MAX))}"`,
    );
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
 * fabricated `ok:true` row would have described. When a bound record and a failure flag are
 * together, the failure is the louder fact and the bound rides the reason beside it — an errored
 * child is never a review that returned.
 */
export function failedChild(
  result: DispatchResult,
  boundEnd: string | undefined,
): string | undefined {
  if (result.ok && result.killCause === undefined && result.errorStop === undefined)
    return undefined;
  // The provider's stop object is not a sentence: the reason names the provider's message when it
  // carried one, and the stopReason when it did not. A template over the object read `[object Object]`.
  const why =
    result.killCause ??
    (result.errorStop === undefined
      ? undefined
      : (result.errorStop.message ?? result.errorStop.reason)) ??
    `exit ${String(result.exitCode)}`;
  return `the proof reviewer failed (${why})${boundEnd === undefined ? "" : `; ${boundEnd}`}`;
}

/**
 * A child that ended with no review to keep, through no act of the run: silence before its model gave
 * one token, or a provider's refusal before it filed a finding. It says nothing about the work.
 */
export function endedWithoutReview(result: DispatchResult): boolean {
  if (result.killCause !== undefined)
    return (
      result.killCause === "inactivity" &&
      result.usage?.output === 0 &&
      result.usage.toolCalls === 0
    );
  if (result.errorStop === undefined || result.boundedPartial !== undefined) return false;
  return !/^\W*(?:\d+[.)]\W*)?(?:critical\s+)?finding/im.test(result.text);
}

/**
 * The bound's clause with its `said="…"` quote removed — for the reason of a review that was ENDED
 * rather than one that answered. The quote is the child's own prose (`clip(result.text)`), and
 * quoting it is how a bound-ended review reads as a review that vouched for itself: the reason names
 * the bound, its `key=value` tokens and its own counters (turns/tokens), never what the child said.
 * Every other reader of `boundClause` keeps the quote for the operator.
 */
export function boundEndWithoutQuote(boundEnd: string): string {
  return boundEnd.replace(/ said="[^"]*"/, "");
}

/**
 * The reason line for a review child stopped at its budget: the step's own sentence,
 * with the bound's facts appended when a bound ended the child. A child the step's
 * clock stopped with no bound record of its own keeps the sentence alone, unchanged.
 */
export function budgetStopped(result: DispatchResult, fired: BudgetFired): string {
  const sentence = budgetSentence("review", fired);
  const clause = boundClause(result, fired.pace === undefined);
  return clause === undefined ? sentence : `${sentence}; ${clause}`;
}
