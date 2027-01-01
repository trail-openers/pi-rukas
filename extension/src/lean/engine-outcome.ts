/**
 * lean/engine-outcome — outcome attachment and run-level ready facts.
 *
 * The engine owns the step log; these pure record transformations keep its runner small without
 * changing the log's ownership rules.
 */
import type { LeanRun, Outcome } from "./state.ts";

/** Attach an outcome to one step, leaving the others alone. */
export function withOutcome(run: LeanRun, key: string, outcome: Outcome, endedAt: number): LeanRun {
  return {
    ...run,
    steps: run.steps.map((s) =>
      s.key === key ? { key, state: s.state, startedAt: s.startedAt, endedAt, outcome } : s,
    ),
  };
}

/**
 * Copy `ready`'s two run-level fields off its verdict onto the run — field by
 * field, and only from `ready`, because each is owned by that step's verdict
 * (`OWNER_OF_FIELD`) and a step that cannot own a field on the record cannot put
 * it there either. The config is NOT one of them: every step reads it through the
 * loader at the run's base, so a snapshot on the record would be a second answer
 * to one question, and one a hand edit could change.
 */
export function applyReadyFacts(run: LeanRun, outcome: Outcome): LeanRun {
  return {
    ...run,
    ...(outcome.baseSha === undefined || run.baseSha !== "" ? {} : { baseSha: outcome.baseSha }),
    ...(outcome.derivedSpec === undefined ? {} : { derivedSpec: outcome.derivedSpec }),
  };
}
