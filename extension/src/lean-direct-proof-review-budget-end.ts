/**
 * lean-direct-proof-review-budget-end — the arms of the direct proof review that run when the
 * reviewer child was STOPPED, before any reply is parsed (#2943 AC4, #3043 AC2).
 *
 * Split from `lean-direct-proof-review.ts` along the seam between *what ended the child* and
 * *what it found*: this module decides the outcome of a child the step's budget ended or a bound
 * cut, reading what the child already filed out of its reply and its scratch tree through the same
 * reader the unreadable-reply path uses. The step body keeps the arms that judge a review that
 * answered.
 *
 * The two facts this file keeps distinct, and the invariant they carry:
 *
 *  - a budget breach is a BREACH. The arm stays an error carrying the budget sentence — never
 *    promoted to the disclose-only `done` a bound-ended review gets — so the host still sees an
 *    incomplete review while the counters, the record and the reason carry what the seat filed
 *    (#3043 AC2, the merged breach-stays-a-breach invariant);
 *  - a bound that ENDED the child while it worked is the other shape: with nothing but
 *    never-run verdicts it salvages into the disclose-only `done` (`boundEndIsDone`), and the
 *    failure guard still outranks it — `failed` decides, and an errored child is never a review
 *    that returned.
 *
 * The rows say WHICH lever ended the child: the bound's own word when a bound stamped one, else
 * the step's budget lever (`tokens`, `minutes`, …) — never the `undefined` a bare
 * `String(boundedPartial?.bound)` would print.
 */
import type { ProofFacts } from "./lean-direct-certificate-read.ts";
import type { ProofReviewState } from "./lean-direct-proof-review-arms.ts";
import type { BoundEndKept } from "./lean-direct-proof-review-bound-end.ts";
import {
  boundEndDisclosure,
  unverifiedChecksClause,
} from "./lean-direct-proof-review-bound-end.ts";
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import type { Outcome } from "./lean/state.ts";
import type { BudgetFired } from "./lean/step-budget.ts";
import type { DispatchResult } from "./types.ts";

/** The budget stop's own inputs: the child's result, what its levers froze, and the stop's
 *  sentence. The step's `incomplete` and state come from the arms module, so the reason, the
 *  counters and the durable record are built from the SAME state this arm writes into. */
export interface BudgetStopCtx {
  result: DispatchResult;
  /** The arms' `fired` reader: which ceiling (if any) the step's levers froze. */
  fired: BudgetFired | undefined;
  /** The budget stop's own sentence (budgetStopped). */
  firedReason: string;
}

/** Name the lever that ended the child for the salvage's rows: the bound's own word when a bound
 *  stamped one, else the step's budget lever, phrased the way the budget sentence phrases it. */
export function endedByLever(result: DispatchResult, fired: BudgetFired | undefined): string {
  return result.boundedPartial === undefined
    ? `${fired === undefined ? "budget" : fired.limit} budget`
    : String(result.boundedPartial.bound);
}

/** Re-word the salvage's never-run verdicts for a stop no bound stamped (#3043): the reader wrote
 *  "ended by the undefined bound" because `boundedPartial` is absent; the reason must name the
 *  lever that actually ended the child. A bound's own word is already correct and stays. */
export function rewordNotRun(judged: readonly Judged[], lever: string): Judged[] {
  return judged.map((j) =>
    j.verdict.why.includes("the undefined bound")
      ? {
          ...j,
          verdict: {
            ...j.verdict,
            why: j.verdict.why.replace(/the undefined bound/, () => `the ${lever}`),
          },
        }
      : j,
  );
}

/**
 * Fill the arms' running state from what the stopped child filed, so a returned outcome, the
 * durable record and the reason are all formatted from the SAME kept set. The certificate's
 * HIGH/refused counts are read from `facts.judged`, so the salvage states them the way the check
 * loop does — otherwise an ended review that filed a HIGH certifies as though nothing severe had
 * been reported (the two certificate rows of `test-lean-proof-bound-end-done.ts` go red when the
 * `facts.judged` line is dropped).
 */
export function fillStoppedState(
  state: ProofReviewState,
  facts: ProofFacts,
  kept: BoundEndKept,
): void {
  state.normalised.push(...kept.normalised);
  state.stated = kept.stated;
  state.laid = kept.laid;
  state.judged = kept.judged;
  state.total = kept.total;
  state.unjudged = kept.unjudged;
  // The durable record carries the same fact the reason's UNVERIFIED-CHECKS clause states, per
  // row, so a bench reading the jsonl cannot take a salvaged check for one the head holds.
  state.unverifiedChecks = kept.laidPaths;
  state.claims = kept.claimRows;
  facts.judged = kept.judged;
}

/**
 * The budget stop's incomplete, read THROUGH the salvage: the kept findings ride the counters
 * (`findings=N`), the record and the reason, so a seat that filed two findings and then crossed a
 * ceiling hands back naming two (#3043 AC2). The arm is an error carrying the budget sentence —
 * this function never returns a `done`.
 */
export function budgetStoppedOutcome(
  ctx: BudgetStopCtx,
  arms: { state: ProofReviewState; incomplete: (why: string) => Outcome },
  facts: ProofFacts,
  kept: BoundEndKept,
): Outcome {
  const lever = endedByLever(ctx.result, ctx.fired);
  const judged = rewordNotRun(kept.judged, lever);
  arms.state.judged = judged;
  arms.state.unjudged = {
    verdict: "not-checked",
    why: `ended at the ${lever} before its check ran`,
  };
  facts.judged = judged;
  return withBoundEndSalvage(
    arms.incomplete(
      `${ctx.firedReason}${unverifiedChecksClause(kept.laidPaths)}${boundEndDisclosure(judged, lever)}`,
    ),
    kept,
  );
}

/** Keep the stopped review's finding rows on its outcome for the handback, without changing the
 *  incomplete verdict or the check-execution cap. */
export function withBoundEndSalvage(outcome: Outcome, kept: BoundEndKept): Outcome {
  return kept.rows.length === 0 ? outcome : { ...outcome, directSalvage: kept.rows };
}
