/**
 * lean-direct-proof-review-arms — the arm state of the direct proof review, and the record it writes.
 *
 * Split from `lean-direct-proof-review.ts` along the seam between *deciding* what a review found and
 * *reporting* it: the step body reads the child, parses replies and runs checks;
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
import { neutraliseEvidence } from "./comment-evidence.ts";
import { type ProofEvidence, writeProofRecords } from "./lean-direct-proof-record.ts";
import {
  type ProofFinding,
  proofFindingRowRecord,
  proofReplyEvidence,
  treeRelative,
} from "./lean-direct-proof-review-checks.ts";
import { type ProofNormalised, normalisedNote } from "./lean-direct-proof-review-normalise.ts";
import type { PathNote } from "./lean-direct-proof-review-repath.ts";
import { readChecks, trackedAt } from "./lean-direct-proof-review-tree.ts";
import {
  type Judged,
  disclosure,
  findingRows,
  proofCounts,
  telemetry,
} from "./lean-direct-proof-telemetry.ts";
import { holds } from "./lean-direct-proof-weigh.ts";
import {
  putUnprovenGroup,
  retireUnprovenRows,
  unprovenOutcomeField,
} from "./lean-direct-unproven.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { DISPATCHES_MAX_ROWS } from "./lean/state-dispatches.ts";
import type { Outcome } from "./lean/state.ts";
import type { DispatchUsageRow } from "./lean/step-budget.ts";
import type { DispatchResult } from "./types.ts";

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
  /** The findings the proof record carries — the kept set, after the cap. */
  stated: ProofFinding[];
  /** Findings past the salvage cap, kept only so the public disclosure does not lose them. */
  disclosureFindings?: ProofFinding[];
  /** A readable review reached its normal done arm; an incomplete retry must not erase older rows. */
  complete?: true;
  /** The first reply's findings, before a re-ask changed them; absent when there was no re-ask. */
  firstReply?: ProofFinding[];
  /** Check path -> contents, for the checks this review laid in the scratch tree. */
  laid: ReadonlyMap<string, Buffer>;
  /** How the findings that never ran are described, and why. */
  unjudged?: { verdict: string; why: string };
  /** What an ended reviewer's last words claimed when its reply filed no finding-shaped line —
   *   carried to the reason as a CLAIMED row, so the handback can say the reviewer claimed a review
   *   without quoting those words as the review's reason (#3017 AC4). */
  claims: string[];
  /** Per finding, the path rule that refused its first check and whether a re-ask re-pathed it. */
  paths: ReadonlyMap<ProofFinding, PathNote>;
  /** #3017: the check paths read without being verified against the head tree (a bound-end salvage);
   *   recorded per finding beside the reason's UNVERIFIED-CHECKS clause. */
  unverifiedChecks?: string[];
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
  /** The numeric counts and durable unproven rows beside the reason. */
  counts: (fallbackWhy?: string) => Partial<Outcome>;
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
      ...(state.unverifiedChecks === undefined ? {} : { unverifiedChecks: state.unverifiedChecks }),
      ...(state.unjudged === undefined ? {} : { unjudged: state.unjudged }),
    });
    return recordTag;
  };
  const tail = (): string => {
    const note = normalisedNote(state.normalised);
    return `${state.reaskTag}${note.token}${persist()}${note.skipped}${claimedClause(state.claims)}${disclosure(state.judged)}`;
  };
  const counts = (fallbackWhy?: string): Partial<Outcome> => {
    const rows = findingRows(state.judged.filter(holds)).map(proofFindingRowRecord);
    return {
      ...proofCounts(state.judged, state.total),
      ...(rows.length === 0 ? {} : { directFindings: rows }),
      ...unprovenOutcomeField(state, fallbackWhy),
    };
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
      ...counts(why),
      ...cost(),
    }),
    tail,
    cost,
    numbers: () => telemetry(state.judged, state.total),
    counts,
  };

  function cost(): Partial<Outcome> {
    return rows.length === 0 ? {} : { dispatches: rows.slice(-DISPATCHES_MAX_ROWS) };
  }
}

/** The rows one CLAIMED clause lists — the same cap the bound end's disclosures use. */
const CLAIMED_ROWS = 4;

/**
 * #2757 — record the FIRST reply of an unreadable review before the re-ask goes out: until a
 * readable answer replaces them, the first reply's grammar-valid findings are what the record
 * holds (stated, and never run), and the check files the reviewer wrote — read by the same rule
 * the run uses (untracked, inside the tree) — are an unreadable review's most wanted bytes.
 * Best-effort on the file read: an unreadable check file (the reviewer's own mode bits) must not
 * turn the re-ask path into a throw; the record simply goes without that text.
 */
export async function recordUnreadableFirstReply(
  deps: ReviewDeps,
  state: ProofReviewState,
  scratch: string,
  head: string,
  base: string,
  result: DispatchResult,
): Promise<ReturnType<typeof proofReplyEvidence>> {
  const first = proofReplyEvidence(result.text ?? "");
  state.normalised.push(first.normalised, { kinds: [], skipped: first.stated });
  state.stated = first.valid.map((f) => treeRelative(scratch, f));
  state.unjudged = {
    verdict: "not-checked",
    why: "review incomplete before checks ran",
  };
  const untracked: string[] = [];
  for (const f of state.stated)
    if (!(await trackedAt(deps, scratch, [head, base], f.check))) untracked.push(f.check);
  try {
    state.laid = readChecks(scratch, untracked);
  } catch {
    state.laid = new Map();
  }
  return first;
}

/**
 * The reason's CLAIMED clause (#3017 AC4): what an ended reviewer's last words asserted when its
 * reply filed no finding-shaped line. The rows are neutralised as the arm built them, so this only
 * caps the COUNT and says what fell off — the words are labelled a claim here precisely so no reader
 * takes them for the review's reason, and a claim naming its check paths must not outlive the rows
 * that name them.
 */
function claimedClause(claims: readonly string[]): string {
  if (claims.length === 0) return "";
  const shown = claims.slice(0, CLAIMED_ROWS).map(neutraliseEvidence).join(" / ");
  const dropped = claims.length - CLAIMED_ROWS;
  return `; CLAIMED: ${shown}${dropped > 0 ? ` / +${String(dropped)} more` : ""} (the reviewer's own words, not evidence)`;
}

/** Save the durable disclosure on a review's write-ahead entry, including when the handler throws.
 * A readable done retry replaces the earlier attempt's rows; an incomplete retry merges its rows
 * with the previous attempt instead of letting the engine's shallow progress merge discard them. */
export function noteUnprovenProgress(
  ctx: Pick<HandlerCtx, "steps" | "stepKey" | "noteProgress">,
  state: ProofReviewState,
): void {
  const progress = unprovenOutcomeField(state);
  const fields: Partial<Outcome> = {};
  if (state.complete === true) {
    fields.directUnproven = progress.directUnproven ?? [];
    fields.directProven = progress.directProven ?? [];
  } else if (progress.directUnproven !== undefined || progress.directProven !== undefined) {
    const previous = ctx.steps.find((step) => step.key === ctx.stepKey)?.progress;
    let rows = [...(previous?.directUnproven ?? [])];
    let proven = [...(previous?.directProven ?? [])];
    rows = retireUnprovenRows(rows, proven);
    if (progress.directUnproven !== undefined)
      rows = putUnprovenGroup(rows, progress.directUnproven);
    if (progress.directProven !== undefined) {
      proven = putUnprovenGroup(proven, progress.directProven);
      rows = retireUnprovenRows(rows, progress.directProven);
    }
    fields.directUnproven = rows;
    fields.directProven = proven;
  }
  if (Object.keys(fields).length > 0) ctx.noteProgress?.(fields);
}

/** The empty answer a review starts from: nothing judged, nothing kept, nothing re-asked, nothing claimed. */
export function newProofReviewState(evidence: ProofEvidence): ProofReviewState {
  return {
    judged: [],
    total: 0,
    reaskTag: "",
    normalised: [],
    evidence,
    stated: [],
    laid: new Map(),
    claims: [],
    paths: new Map(),
  };
}
