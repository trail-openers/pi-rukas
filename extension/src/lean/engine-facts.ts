/**
 * lean/engine-facts — the readings of a run's step log the runner consults but
 * does not itself perform: `reasonFor` words why a run ended, and the merge gate
 * (`landEarned`, its refusal wording, and the stamp check that re-asks the gate).
 * All are pure reads of the record, sharing `newestDecided` and the report-state exclusion.
 */
import { directLandEarned, directLandRefusal, landableHead } from "../lean-direct-land.ts";
import { isDirectOnlyRun } from "../lean-direct-review-switch.ts";
import { UNPREPARED_LAND, isUnprepared } from "../lean-unprepared.ts";
import { REPORT_FAILED_KIND, exitCodeFor } from "./machine.ts";
import {
  type LeanRun,
  type LeanState,
  type Outcome,
  type Step,
  isTerminal,
  newestDecided,
} from "./state.ts";

/** The rules the most recent verdict recorded, for a report that could not deliver them. */
function lastFailedRules(steps: readonly { outcome?: Outcome }[]): unknown[] | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const rules = steps[i]?.outcome?.failedRules;
    if (Array.isArray(rules) && rules.length > 0) return rules as unknown[];
  }
  return undefined;
}

/** Why a run ended where it did — for the result record and the summary line. */
export function reasonFor(
  state: LeanState,
  outcome: Outcome | undefined,
  steps: readonly Step[] = [],
): string {
  if (state === "landed") return "merged";
  const rules = outcome?.failedRules;
  if (Array.isArray(rules) && rules.length > 0) return (rules as unknown[]).join("; ");
  // A refusal reaches here as the outcome of its REPORTING step, which carries the rules it
  // posted (or failed to post). One fact, two readers: the rules alone for a comment that went out,
  // and the rules plus the delivery failure for one that did not.
  const judged = state === "not-ready" ? lastFailedRules(steps) : undefined;
  if (Array.isArray(judged) && judged.length > 0) {
    const joined = (judged as unknown[]).join("; ");
    const failure =
      outcome?.kind === REPORT_FAILED_KIND ||
      (outcome?.posted === false && outcome.channel !== "host")
        ? String(outcome.reason ?? outcome.message ?? "report did not land")
        : undefined;
    return failure === undefined ? joined : `${joined}: ${failure}`;
  }
  if (outcome && typeof outcome.reason === "string") {
    // A derive-mode refusal (`ready` + `infra`, e.g. a contract sized L for one run) says
    // its piece ONCE, on the `ready` step; the handback's own "comment posted" is a delivery
    // fact, not the reason the operator needs. The comment carries the reason; so does the
    // summary, read from the same record.
    if (state === "handed-back") {
      const refused = readyInfraReason(steps);
      if (refused !== undefined) return `${outcome.reason}: ${refused}`;
    }
    return outcome.reason;
  }
  if (outcome && typeof outcome.message === "string") return outcome.message;
  return `ended at ${state}`;
}

/** The newest `ready` step's own refusal reason, or `undefined` — the reason a derive
 * handback (`ready` + `infra`) was handed back for, which no later step restates. Scoped to
 * `ready`: it is the state whose `infra` verdict the machine routes to `handback`. */
function readyInfraReason(steps: readonly Step[]): string | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.state !== "ready" || step.outcome?.kind !== "infra") continue;
    const oc = step.outcome;
    const reason = oc.reason ?? oc.message;
    if (typeof reason === "string" && reason.trim() !== "") return reason;
  }
  return undefined;
}

/**
 * Has this run earned the merge? A direct-only run earns it on its certificate and CI green
 * (`lean-direct-land.ts`).
 */
function landEarned(run: LeanRun): boolean {
  if (isUnprepared(run.steps)) return false;
  return directLandEarned(run.steps);
}

/** The reason the record gives for refusing the merge, for the handback line. */
function landRefusal(run: LeanRun): string {
  if (isUnprepared(run.steps)) return UNPREPARED_LAND;
  const direct = isDirectOnlyRun(run.steps) ? landableHead(run.steps) : undefined;
  const withheld = direct === undefined ? undefined : directLandRefusal(run.steps, direct);
  if (withheld !== undefined) return `land refused: ${withheld}`;
  const lastCi = newestDecided(run.steps, "ci");
  return `land refused: no certified direct head (last ci=${lastCi?.outcome?.kind ?? "none"})`;
}

/**
 * Why a stamped `result` is not the answer its own step log gives, or `undefined` when it is.
 *
 * `result` is written only by `endRun`, which writes a terminal state, the code `exitCodeFor`
 * gives it, and a reason. The snapshot fields are a cache, not the record, so a resumed run has
 * to be able to say the stamp it holds could not have come from there. The check:
 *
 *   - the fold must actually have reached a terminal state;
 *   - the code must be the one that state exits with;
 *   - `landed` additionally needs the merge gate to hold of the log — the rule that matters,
 *     since a stamp on the file is read before either `land` gate runs.
 */
function stampedResultRefusal(
  file: string,
  derivedState: LeanState,
  run: LeanRun,
): string | undefined {
  const result = run.result;
  if (result === undefined) return undefined;
  if (!isTerminal(derivedState))
    return `${file}: stamped result disagrees with the step log (the log replays to ${derivedState}, which is not terminal, but the record carries ${JSON.stringify(result)})`;
  if (result.code !== exitCodeFor(derivedState))
    return `${file}: stamped result disagrees with the step log (${derivedState} exits ${exitCodeFor(derivedState)}, the record says ${result.code})`;
  if (derivedState === "landed" && !landEarned(run))
    return `${file}: stamped result disagrees with the step log (${landRefusal(run)}, yet the record claims ${result.code})`;
  return undefined;
}

/** The module's readings, exported as one object so the runner imports one name. */
export const engineFacts = {
  lastFailedRules,
  reasonFor,
  landEarned,
  landRefusal,
  stampedResultRefusal,
};
