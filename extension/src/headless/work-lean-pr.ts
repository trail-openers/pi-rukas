/**
 * headless/work-lean-pr — the PR-side readings of a lean run's record: whether it opened
 * a PR, what head that PR stands on, and whether the run's own gate cleared that exact
 * head.
 *
 * Split from `work-lean-result.ts` along the seam the fields already had: the status and
 * failure readers ask what the run DID, these ask what the run SHIPPED and who certified
 * it. They are also the readers `headless/work-lean-gates.ts` borrows rather than
 * restating — the head fields on `gates.handback` and `prState` share these readers,
 * while verification remains stricter than readiness for a skipped arm. `reviewCompleteOf`
 * sits here for the same reason: it is the same
 * head question read from the other side — not "did the gate certify what shipped" but "did
 * a LENS read what stands on the PR" — and its answer is the published head put against the
 * head the review itself says it judged, a fact this module already owns.
 *
 * The load-bearing rule is in `gateClearedPublishedHead`: a green is worth nothing unless
 * it is about the head that shipped, and a newest step with no outcome is a crash, not a
 * verdict. An explicitly opted-in skipped arm can cover a ready PR without being verified;
 * `gateClearedPublishedHead` never makes that claim. Wherever evidence is missing the
 * answer is `draft`, the safe side — a host told `ready` merges, a host told `draft` goes
 * and looks.
 */

import { isFullCommitSha } from "../commit-sha.ts";
import { gateClearedHead, gateVerifiedHead } from "../lean-direct-land.ts";
import { prReadBackReady } from "../lean-pr-read-back.ts";
import type { OutcomeKind } from "../lean/machine.ts";
import { validPrUrl } from "../lean/state-outcome.ts";
import type { Step } from "../lean/state.ts";
import { newestDecided } from "../lean/state.ts";
import type { IssueResult } from "./result.ts";

/**
 * The newest DECIDED `publish` step's URL, if the run got that far.
 *
 * `newestDecided` is the log's own rule (an outcome-less step is a crash
 * mid-step and has said nothing), so a newer `publish` that decided without a
 * URL reports no URL — reading one from an earlier publish would hand the host
 * the address of a PR this run replaced. The value is then re-checked with the
 * load-time rule `handback` applies rather than trusted: the log this projection
 * reads is a `Step[]`, and the loader is not the only thing that hands one over.
 * A URL that breaks the shape is not a link a host should open, and it is not a
 * PR either — which is why `prState` asks THIS function, not the raw field.
 */
export function prUrlOf(steps: Step[]): string | undefined {
  return validPrUrl(newestDecided(steps, "publish")?.outcome?.prUrl);
}

/**
 * The full head the publish step says it shipped: its typed `publishedHead`,
 * re-checked with the SAME shape rule the loader enforces — the loader is not the
 * only thing that hands a `Step[]` over (an in-memory log from a run that just
 * finished never passed through it), exactly as `prUrlOf` revalidates the URL.
 * A publish that recorded no head, or one that is not an oid, returns
 * `undefined`, and that is what makes `prState` refuse `ready`. The reason line's
 * `at <sha>` is NOT read: prose is what this field exists to replace.
 */
export function publishedHeadOf(publish: Step | undefined): string | undefined {
  const head = publish?.outcome?.publishedHead;
  return typeof head === "string" && isFullCommitSha(head) ? head : undefined;
}

/**
 * The newest step in the WHOLE log whose `state` matches, decided or not. Log
 * POSITION is what makes a verdict the run's current one — `newestDecided` would
 * skip an outcome-less step and let an older verdict speak for a gate that died.
 */
export function newestAttempt(steps: Step[], state: Step["state"]): Step | undefined {
  const at = lastAttempt(steps, state);
  return at < 0 ? undefined : steps[at];
}

/** The same reading as a POSITION, which is what a question about ORDER needs, and -1 when
 * the log holds no such step. Decided or not: a step that started and died is a step that
 * happened, and a `publish` that died mid-push is exactly the case an answer must not gloss
 * over. */
function lastAttempt(steps: Step[], state: Step["state"]): number {
  for (let i = steps.length - 1; i >= 0; i--) if (steps[i]?.state === state) return i;
  return -1;
}

/**
 * Did this run's reviewer certify the head the PR stands on? For a completed review, the direct gate's
 * green about that head, with CI not red, answers through `lean-certified-head.ts`. An adopted run has
 * no `direct` step for that rule to read, so the review's clean certificate answers for its head. A
 * skipped arm is never certified here; `gateCoveragePublishedHead` handles its readiness coverage.
 */
export function gateClearedPublishedHead(steps: Step[], head: string | undefined): boolean {
  return gateVerifiedHead(steps, head);
}

/** Certificate coverage for PR readiness, including the explicitly opted-in skipped arm. */
export function gateCoveragePublishedHead(
  steps: Step[],
  head: string | undefined,
  callerMerge?: "allowed" | "never",
): boolean {
  return gateClearedHead(steps, head, false, callerMerge);
}

/**
 * Was the PR ready, a draft, or was there no PR at all? The typed answer to the
 * question exit 10 cannot ask.
 *
 * - `ready` — the forge was read to say the PR is not a draft, and the review certificate
 *   covers the very head publish says it shipped (including the explicit skipped arm's
 *   recorded opt-in and current decision), with no newest `ci` that is not green; a run
 *   with no `ci` step is unjudged, not refused;
 * - `draft` — the forge said it is one, or anything about the claim is missing;
 * - `none` — no publish step left a PR URL.
 *
 * The newest observation decides. `review` marks a certified head's PR ready AFTER
 * publish opened it as a draft, and records what the forge then answered, so that
 * record speaks before publish's `draft` and before `counters.draft`, which both stand
 * for the moment of the publish (`prReadBackReady` says when it still stands). Without
 * one, the counter must be false and publish must have recorded `draft === false`.
 *
 * `land` reads the forge after that record, so a `land` that neither merged nor left the
 * merge to a person (`Outcome.personMerges`) ends the claim: the PR moved, closed, stopped
 * being mergeable, or nobody could tell.
 *
 * AN UNOBSERVED DRAFT STATE GOES TO `draft`, THE SAFE SIDE. `publish` records
 * the state the forge REPORTED rather than the one it asked for (that is
 * #1920 slice A's rule, and why the field is optional), so a publish outcome
 * with no `draft` is the one case where nobody knows. Guessing `ready` tells a
 * host to merge bytes its own gate never cleared; guessing `draft` costs a
 * person one look at the PR. The asymmetry decides it, and it decides every
 * missing half of the `ready` evidence the same way.
 */
export function prStateOf(
  steps: Step[],
  draftCounter: boolean,
  callerMerge?: "allowed" | "never",
): IssueResult["prState"] {
  const publish = newestDecided(steps, "publish");
  if (publish === undefined || prUrlOf(steps) === undefined) return "none";
  // `ready` is the only claim needing every half of its evidence: the forge said
  // the PR is not a draft, the gate went green, and that green was about the head
  // publish pushed. Anything else is `draft`, the safe side: a host told `ready`
  // merges, a host told `draft` goes and looks.
  if (!(prReadBackReady(steps) ?? (!draftCounter && publish.outcome?.draft === false)))
    return "draft";
  const land = newestAttempt(steps, "land");
  if (land !== undefined && land.outcome?.kind !== "merged" && land.outcome?.personMerges !== true)
    return "draft";
  return gateCoveragePublishedHead(steps, publishedHeadOf(publish), callerMerge)
    ? "ready"
    : "draft";
}

/** The review outcome kind that says the step RETURNED: the proof review's only verdict. */
const REVIEW_DONE: OutcomeKind<"review"> = "done";

/** Is this `done` the proof review's bound-cut arm — a reviewer the bound ended mid-work, whose
 *  findings were read out of its last message and judged nothing? `directSalvage` is written by that
 *  arm alone (`lean-direct-proof-review.ts`), the record's owner table gives the field to no other
 *  step, and the loader rebuilds it only onto a `done` `review` step. It is the fact the arm itself
 *  states, so a review that returned its own verdict — the same `done` kind — still reads complete. */
const boundCutReview = (outcome: Step["outcome"]): boolean =>
  outcome?.kind === REVIEW_DONE &&
  Array.isArray(outcome.directSalvage) &&
  outcome.directSalvage.length > 0;

/**
 * Did this run's review return its verdict, with no stop and no move since?
 * The review's record is the proof review's `done`, and no `publish` may follow it with an undecided attempt.
 * A bound-cut `done` is NOT that record: it says what the reviewer had reached when a bound ended it,
 * and the step's own completion fact stays unset, so the host keeps `review-incomplete` for it (#2996).
 * A switched-off `done` is also not complete: its arm identity, not its kind, says the review was skipped.
 */
export function reviewCompleteOf(steps: Step[]): boolean {
  const review = lastAttempt(steps, "review");
  if (review < 0) return false;
  const outcome = steps[review]?.outcome;
  if (
    outcome?.kind !== REVIEW_DONE ||
    boundCutReview(outcome) ||
    outcome.directReviewSwitchedOff !== undefined ||
    outcome.directCertificate?.review?.switchedOff === true
  )
    return false;
  return lastAttempt(steps, "publish") < review;
}
