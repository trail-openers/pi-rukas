/**
 * headless/work-lean-fields — the fields of the result document that only `work-lean` writes.
 */
import { redactClip } from "../decision-log.ts";
import { type ReadyVerdict, readyOf } from "../lean-ready-verdict.ts";
import { UNPREPARED_SENTENCE, isUnprepared } from "../lean-unprepared.ts";
import { newestDecided } from "../lean/state.ts";
import type { LeanRun } from "../lean/state.ts";

/** `mergePermission`: the caller's `--merge`
 * as the record holds it and, once `land` answered, its sentence naming the source; absent on a run that
 * stated nothing and never reached `land`. `localVerification` and its sentence: only on an unprepared run
 * (`lean-unprepared.ts`), from what `ready` recorded. */
export type LeanOnly = {
  /** Is the head ready, and why (`lean-ready-verdict.ts`): a report, which no other field reads. */
  ready?: ReadyVerdict;
  mergePermission?: { caller: string; land?: string };
  localVerification?: "not-configured";
  localVerificationNote?: string;
};

/** The caller's permission and the unprepared run's note, from the run record. `max` bounds the sentence. */
export function leanFields(run: LeanRun, max: number): LeanOnly {
  const land = newestDecided(run.steps, "land")?.outcome?.reason;
  const { reasons, ...ready } = readyOf(run);
  return {
    ready: { ...ready, reasons: reasons.map((r) => ({ ...r, why: redactClip(r.why, max) })) },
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
