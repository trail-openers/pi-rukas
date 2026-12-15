/**
 * lean-handback-cause — what a handback comment says the run ended on (#2667).
 *
 * The reporting step's NEEDING line is a reading of the step log. `lean/handback.ts` owns the comment and
 * the order of causes; this module owns the handback's finding shape and the `ended by an error` reading.
 */
import { inert } from "./lean-derive-inert.ts";
import { newestDecidedWorkStep } from "./lean/handback-heads.ts";
import type { Step } from "./lean/state.ts";

/**
 * What the head rule answers for one log; the shape `lean/handback-heads.ts` declares. `applies` is true
 * when this handback stands over bytes no gate of this run certified and names what it can ship.
 */
export interface HandbackFindings {
  applies: boolean;
  /** Why nothing is shipped, in the finding's own words, when there is no head to ship. */
  reason?: string;
  /** The draft-publish arm's own claim, set only for that arm: the head publish pushed, unverified. */
  shippedHead?: string;
  shippedVerified?: false;
  /** The head to record when origin cannot be read: a direct-only run's delivered head. */
  fallbackHead?: string;
}

/**
 * The cause the run ended on, for the ONE shape that had no cause line at all: a `review` step that THREW
 * and whose run was STAMPED where it stood. Its record is an error outcome, not a verdict, and the operator
 * needs the two facts apart — the step never finished, and here is what stopped it. The sentence under the
 * heading is the throw's, unedited.
 *
 * Two exclusions, both load-bearing. A step that ended the run with a VERDICT is not this reading's
 * subject: a red `verify` or `ci` already spoke for itself, and quoting it under a review heading buries
 * the answer a developer can act on. And a review throw the engine ROUTED into the reporting step is not
 * either: that step runs with its own visit in the log, quotes the throw verbatim as the run's cause, and
 * needs no heading over its own words — only the stamped run, which gets no step at all, has a cause
 * nobody said.
 */
export function endedBy(steps: Step[]): string | undefined {
  const ended = newestDecidedWorkStep(steps);
  // An unprepared run whose direct step kept nothing: that step's own words are the whole cause.
  if (ended?.outcome?.kind === "no-runner") return ended.outcome.reason;
  if (ended?.state !== "review" || ended.outcome?.kind !== "error") return undefined;
  if (steps.some((s) => s.state === "handback" || s.state === "decline")) return undefined;
  const reason = ended.outcome.message ?? ended.outcome.reason;
  if (typeof reason !== "string" || reason.trim() === "") return undefined;
  // A bare engine error is not a handoff because nobody said which step owed the work; this says so,
  // once. The clause is stated one time with the reason after it, never twice around it.
  return `the review did not complete: ${reason}`;
}

/**
 * The `ready` step's own refusal, when that is why the run handed back. The engine routes a
 * `ready` + `infra` verdict to `handback` — a derivation the engine could not complete, e.g. a
 * contract it sized too large for one run — and that verdict is the ONLY record of the reason:
 * no other reader of the NEEDING line scans a non-`ci` work step, so without this reading the
 * comment prints the generic fallback and the operator cannot tell the ticket must be split.
 * Keyed on both the state and the kind, so a `ready` `error` (which `terminalCause` quotes from
 * any step) is never double-read here. The reason is the CHILD's text put into a line the operator
 * reads — a refusal quotes a refused DECISION quote or a refused contract's rendered block, both of
 * which can reproduce what the issue hides — so it leaves through the same {@link inert} every other
 * derive text passes through before it is recorded, exactly as the parser's own refusals do in
 * `lean-derive-reply.ts`.
 */
export function refusedByReady(steps: readonly Step[]): string | undefined {
  const ended = newestDecidedWorkStep(steps);
  if (ended?.state !== "ready" || ended.outcome?.kind !== "infra") return undefined;
  const reason = ended.outcome.reason ?? ended.outcome.message;
  if (typeof reason !== "string" || reason.trim() === "") return undefined;
  return inert(reason);
}
