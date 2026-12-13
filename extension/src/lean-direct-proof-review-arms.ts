/**
 * lean-direct-proof-review-arms — the arm state of the direct proof review, and the record it writes.
 *
 * Split from `lean-direct-proof-review.ts` along the seam between *deciding* what a review found and
 * *reporting* it: the step body reads the child, parses replies, runs checks and drives the fix loop;
 * this module holds the running answer every arm reports from (findings kept, verdicts reached, what
 * was re-asked, what was laid and normalised), writes the durable per-check record once, and formats
 * the reason's trailing clauses and the engine's error route from that state.
 *
 * One holder rather than locals because every arm writes several of these fields and then formats all
 * of them, and the scratch tree's `finally` must persist the SAME state a returned outcome was
 * formatted from — a second copy would let a throw write a record about findings the outcome never
 * disclosed. The record write stays best-effort: the outcome never depends on it, and `checks=` /
 * `checksUnwritten=` is how the reason says which happened.
 */
import { type ProofEvidence, writeProofRecords } from "./lean-direct-proof-record.ts";
import type { ProofFinding } from "./lean-direct-proof-review-checks.ts";
import { type ProofNormalised, normalisedNote } from "./lean-direct-proof-review-normalise.ts";
import type { PathNote } from "./lean-direct-proof-review-repath.ts";
import { type Judged, disclosure, proofCounts, telemetry } from "./lean-direct-proof-telemetry.ts";
import { DISPATCHES_MAX_ROWS } from "./lean/state-dispatches.ts";
import type { Outcome } from "./lean/state.ts";
import type { DispatchUsageRow } from "./lean/step-budget.ts";

/** Everything the arms accumulate before any of them formats an outcome. Mutated by each arm as it
 *  reads and read whole by `incomplete`/`tail`/`persist` — never copied, so a reason, a durable record
 *  and a returned outcome cannot disagree about the same review. */
export interface ProofReviewState {
  /** Findings read to a verdict, in the order they were judged — the certificate reads these. */
  judged: Judged[];
  /** Every finding-shaped line the replies held; `unproven` is this minus what was proven. */
  total: number;
  /** The re-ask this review spent, in the reason's own tokens (` reask=true`, ` reaskFirstShaped=N`). */
  reaskTag: string;
  /** What reading each reply normalised, and the lines it skipped: disclosed on every arm. */
  normalised: (ProofNormalised | undefined)[];
  /** The evidence the durable record is written from, and the reason's token naming it. */
  evidence: ProofEvidence;
  /** The findings the record and the disclosure carry — the kept set, after the cap. */
  stated: ProofFinding[];
  /** The first reply's findings, before a re-ask changed them; absent when there was no re-ask. */
  firstReply?: ProofFinding[];
  /** Check path -> contents, for the checks this review laid in the scratch tree. */
  laid: ReadonlyMap<string, Buffer>;
  /** How the findings that never ran are described, and why. */
  unjudged?: { verdict: string; why: string };
  /** Per finding, the path rule that refused its first check and whether a re-ask re-pathed it. */
  paths: ReadonlyMap<ProofFinding, PathNote>;
}

/** Where the record is written and the reason's `checks=` token points: the run, its issue, this
 *  review's stamp, and the head/base the checks were run against. */
export interface ProofRecordTarget {
  repoRoot: string;
  issue: number;
  stamp: number;
  head: string;
  base: string;
}

export interface ProofReviewArms {
  /** The state the step's arms assign into as they read; the arms module reads it to format. */
  readonly state: ProofReviewState;
  /** The engine's error route, RETURNED rather than thrown so the record keeps a reason and the rows. */
  incomplete: (why: string) => Outcome;
  /** The reason's trailing clauses: re-ask tokens, the normalisation note, `checks=`, SKIPPED rows, disclosure. */
  tail: () => string;
  /** The dispatch rows on the outcome, bounded; nothing when the review dispatched nothing. */
  cost: () => Partial<Outcome>;
  /** The numeric clause every arm's reason carries (`findings=… proven=… selfReview=true`). */
  numbers: () => string;
  /** The same counts as typed fields beside the reason. */
  counts: () => Partial<Outcome>;
}

export function proofReviewArms(
  /** The state to report from. The step owns it — `newProofReviewState` builds the empty one — so a
   *  caller that needs the same box for its own reading holds the reference, not a copy. */
  state: ProofReviewState,
  /** The clock's `ended()` clause — what ended the child, when a bound did. */
  ended: () => string,
  target: ProofRecordTarget,
  rows: readonly DispatchUsageRow[],
): ProofReviewArms {
  // The durable record's tag, once written; `persist` never writes it twice, so a returned outcome and
  // the scratch tree's `finally` cannot produce two files for one review.
  let recordTag: string | undefined;
  const persist = (): string => {
    if (state.stated.length === 0) return "";
    recordTag ??= writeProofRecords({
      ...target,
      findings: state.stated,
      judged: state.judged,
      checks: state.laid,
      evidence: state.evidence,
      firstReply: state.firstReply,
      paths: state.paths,
      ...(state.unjudged === undefined ? {} : { unjudged: state.unjudged }),
    });
    return recordTag;
  };
  const tail = (): string => {
    const note = normalisedNote(state.normalised);
    return `${state.reaskTag}${note.token}${persist()}${note.skipped}${disclosure(state.judged)}`;
  };
  return {
    state,
    incomplete: (why: string): Outcome => ({
      kind: "error",
      message: `review incomplete: ${why}${ended()}`,
      reason: `review incomplete: ${why}${ended()}; ${telemetry(state.judged, state.total)}${tail()}`,
      // #2943 AC4 — the counts ride the INCOMPLETE arm too: the field evidence that ticket is built
      // on is two reviews that hit the budget with `findings=0 proven=0`, and a host that can only
      // read the numbers off a green outcome cannot see them.
      ...proofCounts(state.judged, state.total),
      ...cost(),
    }),
    tail,
    cost,
    numbers: () => telemetry(state.judged, state.total),
    counts: () => proofCounts(state.judged, state.total),
  };

  function cost(): Partial<Outcome> {
    return rows.length === 0 ? {} : { dispatches: rows.slice(-DISPATCHES_MAX_ROWS) };
  }
}

/** The empty answer a review starts from: nothing judged, nothing kept, nothing re-asked. */
export function newProofReviewState(evidence: ProofEvidence): ProofReviewState {
  return {
    judged: [],
    total: 0,
    reaskTag: "",
    normalised: [],
    evidence,
    stated: [],
    laid: new Map(),
    paths: new Map(),
  };
}
