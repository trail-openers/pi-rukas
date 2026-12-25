/**
 * lean-handback-cause — what a handback comment says the run ended on (#2667).
 *
 * The reporting step's NEEDING line is a reading of the step log. `lean/handback.ts` owns the comment and
 * the order of causes; this module owns the handback's finding shape and the `ended by an error` reading.
 */
import { inert } from "./lean-derive-inert.ts";
import { directFellCauseSentence, newestDirectFellCause } from "./lean-direct-fell-cause.ts";
import { newestDecidedWorkStep } from "./lean/handback-heads.ts";
import type { Step } from "./lean/state.ts";

/**
 * What the head rule answers for one log; the shape `lean/handback-heads.ts` declares. `applies` is true
 * when this handback stands over a published head no gate of this run certified, and names it.
 */
export interface HandbackFindings {
  applies: boolean;
  /** The head the run published, which no gate certified. */
  shippedHead?: string;
  shippedVerified?: false;
}

/**
 * The cause an unprepared run's direct step gave when it kept nothing: that step's own words are the whole
 * cause, and the comment says them unedited.
 */
export function endedBy(steps: Step[]): string | undefined {
  const ended = newestDecidedWorkStep(steps);
  if (ended?.outcome?.kind === "no-runner") return ended.outcome.reason;
  return undefined;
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

/**
 * The fold arm that dropped a direct fall-through, when one did (#3025). The direct step's
 * fell-through record names which fold arm lost the work — kept nothing, or threw — in its own
 * schema-checked `directFellCause` field, and without this reader the comment printed the generic
 * fallback for exactly the fall-throughs whose cause the run DID record.
 *
 * The reader is keyed on the field alone, and sits AFTER {@link endedBy} in `neededFromLog`: the
 * `no-runner` wording an unprepared run posts stays exactly as pinned, and the purse, config and
 * no-head arms carry no field, so their reasons pass through untouched.
 */
export function directFellCause(steps: readonly Step[]): string | undefined {
  const cause = newestDirectFellCause(steps);
  return cause === undefined ? undefined : directFellCauseSentence(cause);
}

/**
 * A direct fall-through's own reason, when no fold cause was recorded: the purse, config and
 * no-head arms answer for themselves and carry no field, and until this reader none of them had a
 * line at all — the comment printed the generic fallback while the step had recorded its reason
 * verbatim. Keyed on the field's ABSENCE, so a fold arm always speaks through {@link directFellCause}
 * and the wordings here are the ones the existing rows pin.
 */
export function directFellReason(steps: readonly Step[]): string | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.state !== "direct" || step.outcome?.kind !== "fell-through") continue;
    const reason = step.outcome.reason ?? step.outcome.message;
    return typeof reason === "string" && reason.trim() !== "" ? reason : undefined;
  }
  return undefined;
}
