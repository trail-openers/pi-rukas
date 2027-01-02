/** Merge fields saved by a running step into its own write-ahead record. */
import type { LeanRun, Outcome } from "./state.ts";

export function mergeProgress(current: LeanRun, key: string, fields: Partial<Outcome>): LeanRun {
  return {
    ...current,
    steps: current.steps.map((step) => {
      if (step.key !== key) return step;
      const progress: Record<string, unknown> = { ...step.progress };
      for (const [field, value] of Object.entries(fields)) {
        if (value === undefined) delete progress[field];
        else progress[field] = value;
      }
      return { ...step, progress: progress as typeof step.progress };
    }),
  };
}
