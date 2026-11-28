import { directVerifyProblem } from "../lean-direct-fields.ts";
/**
 * lean/state-outcome-records — one table: each step record another module owns, and the rule
 * that keeps it honest.
 *
 * `state-outcome.ts` keeps `DISPATCH_STATES`, `OWNER_OF_FIELD` and `outcomeProblem` itself; this
 * file keeps the arms that ask an owning module about its own record type, so the loader reads as
 * the ownership rules plus the primitives it holds itself. Each entry is reached only when the
 * field is present, and quotes the owner module's wording — an operator reading a refused record has
 * to be able to tell a non-list from an empty list from an id that is not `AC<n>`.
 *
 * A field missing from this table is a field nobody validates, so the table and `Outcome` are read
 * together. `repair` and `preserved` take the WHOLE outcome because their rules read the record
 * beside the field (a round that recorded nothing may not carry a verdict).
 */
import { repairOutcomeProblem } from "../oracle-repair-fields.ts";
import { preservedOutcomeProblem } from "../preserved-record.ts";
import { dispatchesProblem, reviewBoundProblem } from "./state-dispatches.ts";
import { redRecordProblem, reviewRecordProblem } from "./state-outcome-gates.ts";
import {
  blockedByProblem,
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
  blockedBy: blockedByProblem,
  repair: (oc) => repairOutcomeProblem(oc as Record<string, unknown>),
  directVerify: directVerifyProblem,
  preserved: (oc) => preservedOutcomeProblem(oc as Record<string, unknown>),
  preexistingFailures: preexistingFailuresProblem,
  projectRoster: projectRosterProblem,
  dispatches: dispatchesProblem,
  reviewBound: reviewBoundProblem,
  review: reviewRecordProblem,
  red: redRecordProblem,
};
