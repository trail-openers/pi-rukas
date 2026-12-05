/**
 * headless/work-lean-fields — the fields of the result document that only `work-lean` writes.
 */
import { redactClip } from "../decision-log.ts";
import { UNPREPARED_SENTENCE, isUnprepared } from "../lean-unprepared.ts";
import { newestDecided } from "../lean/state.ts";
import type { LeanRun } from "../lean/state.ts";

/** `preFixHead`: the full head the newest `review` fix wave started from, saved by the review step before its
 * fixer ran (`holdPreFixHead`, `lean/review-log.ts`); absent when no review recorded one. Lean-only,
 * so it is typed here rather than on the shared `IssueResult`. `mergePermission`: the caller's `--merge`
 * as the record holds it and, once `land` answered, its sentence naming the source; absent on a run that
 * stated nothing and never reached `land`. `localVerification` and its sentence: only on an unprepared run
 * (`lean-unprepared.ts`), from what `ready` recorded. */
export type LeanOnly = {
  preFixHead?: string;
  mergePermission?: { caller: string; land?: string };
  localVerification?: "not-configured";
  localVerificationNote?: string;
};

/** The caller's permission and the unprepared run's note, from the run record. `max` bounds the sentence. */
export function leanFields(run: LeanRun, max: number): LeanOnly {
  const land = newestDecided(run.steps, "land")?.outcome?.reason;
  return {
    ...(isUnprepared(run.steps)
      ? { localVerification: "not-configured" as const, localVerificationNote: UNPREPARED_SENTENCE }
      : {}),
    ...(run.callerMerge === undefined && land === undefined
      ? {}
      : {
          mergePermission: {
            caller: run.callerMerge ?? "not stated",
            ...(land === undefined ? {} : { land: redactClip(land, max) }),
          },
        }),
  };
}
