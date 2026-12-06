/**
 * lean-log — the criterion -> tests map and the frozen map, unioned over the step log.
 *
 * Pure over `Step[]`, so every lean step that reads either map reads the same record. A map is read off
 * whichever steps recorded it; a run whose log records none reads it empty.
 */
import type { Step } from "./lean/state.ts";

/** The frozen map: every `frozen` a step recorded, in order. */
export function frozenFromLog(steps: Step[]): Record<string, string> {
  const frozen: Record<string, string> = {};
  for (const step of steps)
    for (const [rel, sha] of Object.entries(step.outcome?.frozen ?? {})) frozen[rel] = sha;
  return frozen;
}

/** The criterion -> tests map, unioned over every step that recorded one. */
export function testsFromLog(steps: Step[]): Record<string, string[]> {
  const tests: Record<string, string[]> = {};
  for (const step of steps) {
    for (const [id, files] of Object.entries(step.outcome?.tests ?? {})) {
      const seen = new Set(tests[id] ?? []);
      for (const f of files) seen.add(f);
      tests[id] = [...seen];
    }
  }
  return tests;
}
