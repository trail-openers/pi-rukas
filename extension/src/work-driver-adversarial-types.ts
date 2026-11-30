/**
 * work-driver-adversarial-types — the shared adversarial-gate types
 * (AdversarialOutcome / round records) + the per-workstream retry budget
 * + the fix pass's `PendingFix` (the fix-request shape the gate, its park
 * report and its handoff all read), split from
 * work-driver-adversarial-fanout.ts (AGENTS.md §12 file-size limit). The
 * fan-out module and its consumers (work-driver-adversarial.ts,
 * work-driver-adversarial-capkill.ts, work-driver-adversarial-reentry.ts) and
 * the fix pass (work-driver-adversarial-fix.ts, work-driver-adversarial-plumb.ts)
 * import them from here.
 */

import type { WorkEvent } from "./workflow-state.ts";

/** #486 — the driver's per-workstream adversarial retry budget. Matches the #308 router's TRANSIENT_MAX_RETRIES shape (2 retries = up to 3 total attempts). */
export const ADVERSARIAL_PER_WS_MAX_RETRIES = 2;

/**
 * One fix request the adversarial gate raised and the fix pass has not cleared:
 * which workstream, which round, and the findings that triggered it. The gate
 * reads it to dispatch, the park report reads it to name the round it attempted,
 * and `pipelineState.pendingFixes` persists it so a resumed cycle can see what
 * was outstanding. Lives here (not in the gate module) because the gate and the
 * plumb module both consume it and neither may own the other's copy.
 */
export interface PendingFix {
  workstreamId: string;
  round: number;
  findings: string;
}

export type AdversarialRoundStatus =
  | "CRITICAL_ISSUES_FOUND"
  | "ISSUES_FOUND"
  | "MINOR_OBSERVATIONS"
  | "APPROVED";

export interface AdversarialRoundRecord {
  round: number;
  status: AdversarialRoundStatus;
  verdictParsed: boolean;
  verdictFromReask?: boolean;
  reaskFailure?: string;
}

export interface AdversarialOutcome {
  id: string;
  ok: boolean;
  /** Reviews this workstream actually executed. */
  rounds: number;
  /** #485 — per-round verdict records, persisted verbatim. */
  records: AdversarialRoundRecord[];
  /** #298 — the loop died on infrastructure: no verdict exists. */
  infra: boolean;
  /** The loop threw before any review ran. */
  threw: boolean;
  /** #286 — empty diff, loop skipped (counts as a pass). */
  skipped: boolean;
  /** #486 — a prior run's infra-failure outcome for this workstream. */
  priorInfra: boolean;
  /** #1634 — the failure was the driver's own diff READ (no worktree, a
   * non-repository directory, a `git diff` that failed), not the reviewer's
   * child. The aggregate parks with `adversarial-diff-unreadable` instead of
   * the reviewer-infra cap, and it never counts as an approval. */
  diffUnreadable?: boolean;
  /** #486 — a prior run's VERDICT outcome (approved / rejected / skipped-empty-diff). Final and NOT re-run on re-entry; the event loop below re-emits the prior verdict from this record so the log stays complete after the splice replaces the prior pass's batch. */
  priorVerdict?: "approved" | "rejected" | "skipped-empty-diff";
  rejectionText?: string;
  /** #1114 — a parsed non-terminal verdict: this workstream goes back to develop as a fix pass. */
  fixRequested?: boolean;
  /** #1114 — the reviewer's findings for a fix pass (the develop prompt's data). */
  fixFindings?: string;
  /** Non-blocking findings outstanding when this workstream passed. */
  passFindings?: string;
  errorTail?: string;
  /** #79 — identical provider failures in a row the loop already saw; ≥2 is not retried in-step. */
  providerRepeats?: number;
  /** #543 — a loop / token-budget cap kill, threaded from the inner spawn.
   * #1243 — widened to the watchdog kills too, for the RETRY LADDER only (see
   * `retryLadderKillCause`): a `provider-severed` classification that is really
   * a self-kill used to buy the minutes floor, because the classifier was never
   * given the cause. Cap-kill PARKING still reads only loop / token-budget —
   * `capHitForCapKill` narrows on the value, so widening the field cannot
   * promote a watchdog kill into a fixed-literal cap. */
  killCause?:
    | "timeout"
    | "inactivity"
    | "tool-inactivity"
    | "abort"
    | "loop"
    | "token-budget"
    | "plan-timeout"
    | "child-bound"
    | "no-progress"
    | "stuck-tool"
    /** #2644 — the caller's hung-request lever ended the reviewer. Carried for reporting and for
     * the no-retry decision; never promoted into a cap the lane does not own. */
    | "stall"
    /** #1827 — the reviewer re-read its own skill file past the cap. Carried
     * for REPORTING only: never promoted into `capKillOutcomeFields` /
     * `DISPATCH_CAP_KILL_CAUSES`, so it cannot park a cycle on a fixed-literal
     * cap it does not own. */
    | "review-skill-reread";
  // #1827 round 1 — no `review-post-verdict` member. `AdversarialOutcome.killCause`
  // is projected from the reviewer child's `DispatchResult.killCause`, which no
  // longer carries a clean end at all: the stop is `reviewStopReason`, and a
  // stopped reviewer is an ordinary completed round here — verdict parsed, no
  // cause, nothing for the cap/record path to exclude.
  /** #543 — the F1 streak evidence for a loop kill, threaded from the inner
   * spawn's DispatchResult so the driver can persist `capEvidence`. */
  loopEvidence?: { tool: string; count: number };
  /** #543 — the F6 budget + used tokens for a token-budget kill, threaded
   * for the same reason. */
  tokenBudget?: { budget: number; used: number };
  completionEvent?: WorkEvent;
  failureEvent?: WorkEvent;
  branchEvent?: WorkEvent;
  /**
   * #1863 — the write-ahead id this pass cleared in its `finally`, so the
   * fan-out's splice can drop it from `inFlightJobIds`. Each pass holds its own
   * copy of the log (its marker plus its dispatch events), so the merge has to
   * be told which ids its passes finished: `next` never saw the clears.
   */
  clearedJobId?: string;
  /**
   * #1863 — the `label` the persisted `dispatch-started` carried, copied from the
   * marker the fan-out wrote, NOT re-derived at re-emit time. The fan-out re-emits
   * the marker with the batch it splices (see `outcomeEvents`), and a re-emitted
   * record that does not read as the original one is a second audit record of one
   * dispatch. Paired with `markerAt`.
   */
  dispatchLabel?: string;
  /**
   * #1863 — the `at` the persisted `dispatch-started` carried, i.e. the wall-clock
   * moment the dispatch was begun. `outcomeEvents` re-emits the marker and a
   * fabricated value here is not cosmetic: `durationMs` in the headless result
   * document is derived from event `at`s, and one measured cycle reported a
   * 56-year duration for an adversarial step whose marker had been re-stamped
   * `at: 7`. One dispatch, one timestamp — taken from the record.
   */
  markerAt?: number;
  /**
   * #1863 — false when the write-ahead itself failed: the pass minted an id but
   * never dispatched, so it has no `dispatch-started` record to carry, and its
   * id must not be treated as a marker the splice region absorbs.
   */
  markerWritten?: boolean;
}

/** The `outcome` a per-workstream event records. */
export type WorkstreamOutcome = Extract<
  WorkEvent,
  { kind: "adversarial-workstream-outcome" }
>["outcome"];

/** The outcome label one workstream's event records. Total: every outcome has exactly one. */
export function outcomeOf(o: AdversarialOutcome): WorkstreamOutcome {
  if (o.priorVerdict) return o.priorVerdict;
  if (o.fixRequested) return "fix-requested";
  if (o.skipped) return "skipped-empty-diff";
  if (o.threw) return "dispatch-failed";
  if (o.infra) return "infra-failure";
  return o.ok ? "approved" : "rejected";
}
