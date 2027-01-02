import type { AttemptsRecord } from "../lean-direct-attempts.ts";
import type { DirectReviewFields } from "../lean-direct-certificate.ts";
import type { DirectFellCause } from "../lean-direct-fell-cause.ts";
import type { DirectVerifyRecord, TicketReviewRecord } from "../lean-direct-fields.ts";
import type { DirectTakenBack } from "../lean-direct-taken-back.ts";
import type { RefusalFields } from "../lean-refusal-fields.ts";
import type { UnpreparedFields } from "../lean-unprepared.ts";
import type { RequiredOutputCheck } from "../required-output-types.ts";
/**
 * lean/state-outcome-record — what a step's handler returned.
 *
 * `state.ts` owns the on-disk run record and its load rules; this owns the
 * verdict SHAPE the handlers write into it. `state.ts` re-exports the type, so
 * every importer keeps spelling `Outcome` from `state.ts`.
 */
import type { HandoffChannel } from "../work-driver-handoff-channel.ts";
import type { ChildProgressRecord } from "./progress-record.ts";
import type { DerivedSpec } from "./state-derived-spec.ts";
import type { RedRecord } from "./state-outcome-gates.ts";
import type { PreexistingTierRecord } from "./state-outcome-maps.ts";
import type { DispatchUsageRow } from "./step-budget.ts";
/**
 * What a step's handler returned. The engine routes on `kind` and reads the rest
 * for a reason line or a report, so the fields are named rather than left to an
 * index signature: a handler that adds a scratch field is a compile error, which
 * is what keeps the durable log a record of verdicts an operator reads.
 */
export type IssueCloseOutcome = "closed-by-keyword" | "closed-by-landing" | "close-failed";

export interface Outcome extends DirectReviewFields, RefusalFields, UnpreparedFields {
  kind: string;
  reason?: string;
  message?: string;
  failedRules?: string[];
  /** `direct` only: what the delivered head's own gate saw, as disclosure and never as a verdict.
   *  It licenses no green and clears no marker. `lean-direct-fields.ts`. */
  directVerify?: DirectVerifyRecord;
  /** `direct` only: the two whole-change reviews and their one correction round. */
  ticketReview?: TicketReviewRecord;
  /** `direct` only: the commit the attempt's fold made and the step delivered. Not `publishedHead`
   *  and not `verifiedHead`: it says what THIS step committed. */
  directHead?: string;
  /** #2929 — `ready` only, and only beside the seeded `adopted` kind: the 40-hex head the verb's
   *  entry check (`lean/adopt.ts`) resolved and cleared against the base. The record's only
   *  evidence of what was adopted, and the head every later step reads for a run that has no
   *  `direct` step. Refused by the loader without the kind, or without the shape. */
  adoptedHead?: string;
  /** `direct` only, on a fold-arm fall-through: which fold arm dropped the work, how many changed
   *  paths it saw, and the throw's message. `lean-direct-fell-cause.ts`. */
  directFellCause?: DirectFellCause;
  /** `direct` only, on either verdict: the protected paths the step's folds took back — what the PR
   *  body and a fall-through's handback print as "Taken back". `lean-direct-taken-back.ts` (#3269). */
  directTakenBack?: DirectTakenBack;
  /** `direct` only, on a delivery: the visit continued one that never answered, so it ran no first
   *  child and its dispatch rows lead with the finisher's. */
  directResumed?: true;
  /** `direct` only, in the `attempts` mode: what the cross-check of the attempts returned and which
   *  attempt the step committed. Its presence is what marks the run as one of that mode. `lean-direct-attempts.ts`. */
  attempts?: AttemptsRecord;
  /** The two fields `ready` owns and the engine copies onto the RUN (`applyReadyFacts`): the commit the config was read at, and — for a `derive` run — the contract the engine drafted, which is durable because a derived one exists nowhere else. Checked on load against the contract's own rules. */
  baseSha?: string;
  derivedSpec?: DerivedSpec;
  /** `publish` only: the PR's https URL as the forge returned it — a recorded fact, not something a later reader guesses from a reason line. */
  prUrl?: string;
  /** `publish` only: the full 40-hex head it pushed, from the value the push
   *  carried — what the result matches against the direct head. */
  publishedHead?: string;
  /** `publish`, and a `land` that put the PR back: whether the PR handed to the forge was a draft — the typed answer a host cannot read off exit 10 or the reason prose. Recorded from the value passed to `prCreate`/`prDraft`, never recomputed. */
  draft?: boolean;
  /** `land` only, on a refusal: a person merges this PR, and nothing the step read speaks against it. Absent on every other refusal, which is how a PR that moved, closed or stopped being mergeable is told apart. */
  personMerges?: true;
  /** `land` only, after a confirmed merge: how the issue backstop ended. */
  issueClose?: IssueCloseOutcome;
  /** `land` only: the read or close disclosure behind the backstop outcome. */
  issueCloseReason?: string;
  /** `handback`/`decline` only: whether the comment reached the forge. The step never throws either way, so this is the ONLY record of a failed post; absent is read as NOT delivered. */
  posted?: boolean;
  /** `handback` only: the forge label leg was attempted after a successful comment post. A closed issue uses the legacy `attention: "issue-closed"` skip instead. */
  labelAttempted?: boolean;
  /** `handback` only: the issue label was verified after that attempt. */
  labelApplied?: boolean;
  /** `handback` only: the forge's bounded, redacted reason when the label leg failed. */
  labelReason?: string;
  /** `handback`/`decline` only: the comment the step built, recorded BEFORE the post was attempted, so a run that could not post still reports what it tried to say. Untrusted text: every reader redacts before publishing. */
  report?: string;
  /** `handback`/`decline` only: the CHANNEL this reporting step acted on — the step's own record, never `PI_ENSEMBLE_HANDOFF_CHANNEL` re-read at projection time, which is what keeps a host's document from contradicting a post the step already made. Absent is read as `"forge"`. */
  channel?: HandoffChannel;
  /** `verify`/`ci` only, on a RED step: the failing tier(s) and the criterion ids the failing checks answer for — the two things a triaging host asks that the clipped first-failure `reason` cannot say. Absent on a green, and on a red whose gate could not name them. */
  red?: RedRecord;
  /** `ci` only, on a RED: the CI checks themselves did not run (no full tier or no forge rows). The kind stays red for routing, but attempt readiness reads this as unverified. */
  ciNotRun?: true;
  /** A check or the full tier failed at the head: the `ci` red that buys a repair. */
  ciFailed?: true;
  /** `ci` only, on a GREEN: the full tier it excused over the base commit — the failures the base run also printed, and the base sha. Absent on every other outcome. */
  preexistingFailures?: Record<string, PreexistingTierRecord>;
  /** `handback` only: the head origin's branch holds once this step finished — the verified one it moved back to, or the unverified one it left standing. Without it a run whose `fixed` review pushed and never re-verified reports a head no gate certified. Absent means nothing was moved and no head needed naming. */
  shippedHead?: string;
  /** `handback` only: whether `shippedHead` is a head this run's own gate certified — the typed answer to "did verify see what shipped", which no other field gives once a fix wave moved the branch. Written with `shippedHead`, and true when origin already held the certified head. */
  shippedVerified?: boolean;
  /** One row per dispatch the step paid for, dead or budget-stopped children included, so the totals a host reads cannot quietly omit the expensive failures. */
  dispatches?: DispatchUsageRow[];
  /** `direct` only: declared report sections the developer did not deliver. */
  missingRequiredOutputs?: string[];
  /** `direct` only: selected report's per-item claimed/verified evidence. */
  requiredOutputEvidence?: RequiredOutputCheck;
  /** `direct` only: the current dispatch while the step is open, or its last ended dispatch. */
  child?: ChildProgressRecord;
  /** `direct` only: an older live dispatch when the newest dispatch has already ended. */
  liveChild?: ChildProgressRecord;
  /** `direct` only: when the step has had no live child; absent while one is live. */
  noChildSince?: number;
}
