import { attemptsProblem } from "../lean-direct-attempts.ts";
import { directFellCauseProblem } from "../lean-direct-fell-cause.ts";
import {
  directMovedProblem,
  directVerifyProblem,
  proofBlockingProblem,
  ticketReviewProblem,
} from "../lean-direct-fields.ts";
import {
  directReviewSkipLandingProblem,
  directReviewSwitchedOffProblem,
} from "../lean-direct-proof-review-switch.ts";
import { directTakenBackProblem } from "../lean-direct-taken-back.ts";
import { prReadBackProblem } from "../lean-pr-read-back.ts";
import { REFUSAL_RULES } from "../lean-refusal-fields.ts";
import { UNPREPARED_RULES } from "../lean-unprepared.ts";
/**
 * lean/state-outcome-records — one table: each step record another module owns, and the rule
 * that keeps it honest.
 *
 * `state-outcome.ts` keeps `DISPATCH_STATES`, `OWNER_OF_FIELD` and `outcomeProblem` itself. Each
 * entry is reached only when the field is present and quotes the owner module's wording. A field
 * missing from this table is a field nobody validates.
 */
import { dispatchesProblem } from "./state-dispatches.ts";
import { redRecordProblem } from "./state-outcome-gates.ts";
import {
  commandCriteriaProblem,
  commandNotRunnableProblem,
  preexistingFailuresProblem,
  projectRosterProblem,
} from "./state-outcome-maps.ts";

/** The shape rule of one record type, keyed by the outcome field that carries it. */
type RecordRule = (value: unknown) => string | undefined;

/** The table, in the order `outcomeProblem` asks it — the order a refusal is reported in. */
export const RECORD_RULES: Readonly<Record<string, RecordRule>> = {
  commandCriteria: commandCriteriaProblem,
  commandNotRunnable: commandNotRunnableProblem,
  directVerify: directVerifyProblem,
  ticketReview: ticketReviewProblem,
  directMoved: directMovedProblem,
  directReviewSwitchedOff: directReviewSwitchedOffProblem,
  directReviewSkipLanding: directReviewSkipLandingProblem,
  proofBlocking: proofBlockingProblem,
  directFellCause: directFellCauseProblem,
  directTakenBack: directTakenBackProblem,
  attempts: attemptsProblem,
  prReadBack: prReadBackProblem,
  projectRoster: projectRosterProblem,
  preexistingFailures: preexistingFailuresProblem,
  dispatches: dispatchesProblem,
  red: redRecordProblem,
  ...REFUSAL_RULES,
  ...UNPREPARED_RULES,
};
