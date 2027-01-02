/**
 * adversarial-usage — the loop's accumulated cost and the round bookkeeping it
 * reports with.
 *
 * `runAdversarialLoop` folds every dispatch result it receives into one
 * usage/cost tally and remembers the last transcript and model it saw, so the
 * result it finally synthesises reports what the WHOLE loop spent rather than
 * what its last round did. Three shapes return early (a rejected verdict
 * policy, a diff that could not be computed, workCwd missing) and each folds
 * through the same tally, so a partial loop's cost is never reported as zero.
 *
 * This file also holds the loop's per-round record: one entry per dispatched
 * round, which the result builders fold into `adversarialRounds`.
 *
 * Split from `adversarial.ts` (AGENTS.md §12, the 500-line gate).
 */

import type { ReaskRoundFailure } from "./adversarial-verdict-reask-child.ts";
import { mergeGateIntegrityEvents, withGateIntegrityEvents } from "./gate-integrity.ts";
import { hasResourceExhaustion, mergeResourceExhaustion } from "./reviewer-resource-failures.ts";
import type {
  AdversarialVerdict,
  DispatchResult,
  DispatchUsage,
  GateIntegrityEvent,
  ResourceExhaustion,
} from "./types.ts";
import { addCount, andFromProvider } from "./usage-fold.ts";

/** What a result carries when nothing ran at all. Module-local: the loop reads
 * the tally's `usage`, and nothing outside this file needs a zeroed shape. */
function emptyUsage(): DispatchUsage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    turns: 0,
    toolCalls: 0,
    toolErrors: 0,
  };
}

/** The loop's running tally, read at CALL time by the result builders. */
export interface UsageTally {
  usage: DispatchUsage;
  lastTranscript: string | undefined;
  lastModel: string | undefined;
  /** Ref-mutation evidence accumulated from every child in this loop. */
  gateIntegrityEvents: GateIntegrityEvent[];
  /** Decorate a result with the events observed so far. */
  decorate: (r: DispatchResult) => DispatchResult;
  /** Fold one dispatch result in: its cost, integrity evidence, transcript, and first model. */
  accumulate: (r: DispatchResult) => void;
  /**
   * Fold a child's COST and gate-integrity evidence in. The re-ask is a child
   * the round paid for, so its tokens and any refused mutation belong in the
   * totals; its transcript and model do not, because the round is the ORIGINAL
   * reviewer's round and its result must keep naming the reviewer's session and model.
   */
  accumulateUsageOnly: (r: DispatchResult) => void;
  /** Fold a reviewer attempt without counting it as another review. */
  accumulateReviewAttempt: (r: DispatchResult) => void;
  /** Count one reviewer round, including evidence from any of its retry attempts. */
  noteReview: (r: DispatchResult, round: number) => void;
}

export function createUsageTally(): UsageTally {
  const usage = emptyUsage();
  let lastTranscript: string | undefined;
  let lastModel: string | undefined;
  const integrity: GateIntegrityEvent[] = [];
  let resourceExhaustion: ResourceExhaustion | undefined;
  let resourceExhaustedReviews = 0;
  const reviewedRounds = new Set<number>();
  const accumulateReviewMetadata = (r: DispatchResult): void => {
    if (r.transcriptPath) lastTranscript = r.transcriptPath;
    if (r.model && !lastModel) lastModel = r.model;
  };
  const accumulateResource = (r: DispatchResult, countReview: boolean): void => {
    if (r.role !== "adversarial-developer") return;
    resourceExhaustion = mergeResourceExhaustion(resourceExhaustion, r.resourceExhaustion);
    if (countReview)
      resourceExhaustedReviews +=
        r.resourceExhaustedReviews ?? (hasResourceExhaustion(r.resourceExhaustion) ? 1 : 0);
  };
  return {
    usage,
    get gateIntegrityEvents() {
      return integrity;
    },
    decorate: (r: DispatchResult) => {
      const decorated = withGateIntegrityEvents(r, integrity);
      if (r.role !== "adversarial-loop") return decorated;
      const evidence = mergeResourceExhaustion(decorated.resourceExhaustion, resourceExhaustion);
      if (evidence === undefined && resourceExhaustedReviews === 0) return decorated;
      return {
        ...decorated,
        ...(evidence === undefined ? {} : { resourceExhaustion: evidence }),
        ...(resourceExhaustedReviews > 0 ? { resourceExhaustedReviews } : {}),
      };
    },
    get lastTranscript() {
      return lastTranscript;
    },
    get lastModel() {
      return lastModel;
    },
    accumulate: (r: DispatchResult) => {
      accumulateUsage(r);
      accumulateIntegrity(r);
      accumulateResource(r, true);
      accumulateReviewMetadata(r);
    },
    accumulateUsageOnly: (r: DispatchResult) => {
      accumulateUsage(r);
      accumulateIntegrity(r);
      accumulateResource(r, false);
    },
    accumulateReviewAttempt: (r: DispatchResult) => {
      accumulateUsage(r);
      accumulateIntegrity(r);
      accumulateResource(r, false);
      accumulateReviewMetadata(r);
    },
    noteReview: (r: DispatchResult, round: number) => {
      if (r.role !== "adversarial-developer") return;
      resourceExhaustion = mergeResourceExhaustion(resourceExhaustion, r.resourceExhaustion);
      if (reviewedRounds.has(round)) return;
      reviewedRounds.add(round);
      resourceExhaustedReviews +=
        r.resourceExhaustedReviews ?? (hasResourceExhaustion(r.resourceExhaustion) ? 1 : 0);
    },
  };

  function accumulateIntegrity(r: DispatchResult): void {
    const merged = mergeGateIntegrityEvents(integrity, r.gateIntegrityEvents);
    integrity.splice(0, integrity.length, ...merged);
  }

  /** The cost half of {@link accumulate}, alone. */
  function accumulateUsage(r: DispatchResult): void {
    if (!r.usage) return;
    usage.input += r.usage.input;
    usage.output += r.usage.output;
    usage.cacheRead += r.usage.cacheRead;
    usage.cacheWrite += r.usage.cacheWrite;
    usage.cost += r.usage.cost;
    usage.costFromProvider = andFromProvider(usage.costFromProvider, r.usage.costFromProvider);
    usage.turns += r.usage.turns;
    usage.toolCalls = addCount(usage.toolCalls, r.usage.toolCalls);
    usage.toolErrors = addCount(usage.toolErrors, r.usage.toolErrors);
  }
}

/** One round's outcome, as the loop records it for the ledger and the report. */
export interface RoundRecord {
  round: number;
  verdict: AdversarialVerdict;
  ms: number;
  /** The verdict came from the re-ask rather than from the reviewer's own reply;
   * `false` when the re-ask was attempted and failed (#2745). Absent for every
   * round no re-ask touched, so the record of the pre-re-ask loop is unchanged. */
  verdictFromReask?: boolean;
  /** Why a re-ask that ran recovered nothing (#2745); present only beside `false`. */
  reaskFailure?: ReaskRoundFailure;
}
