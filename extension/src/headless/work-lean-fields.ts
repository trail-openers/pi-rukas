/**
 * headless/work-lean-fields — the fields of the result document that only `work-lean` writes.
 */
import { redactClip } from "../decision-log.ts";
import { readyFromLog } from "../lean-direct-attempts-ready.ts";
import type { AttemptRow, ReadyVerdict } from "../lean-direct-attempts.ts";
import { UNPREPARED_SENTENCE, isUnprepared } from "../lean-unprepared.ts";
import type { IssueCloseOutcome } from "../lean/state-outcome-record.ts";
import { newestDecided } from "../lean/state.ts";
import type { LeanRun } from "../lean/state.ts";

/** `mergePermission`: the caller's `--merge`
 * as the record holds it and, once `land` answered, its sentence naming the source; absent on a run that
 * stated nothing and never reached `land`. `localVerification` and its sentence: only on an unprepared run
 * (`lean-unprepared.ts`), from what `ready` recorded. */
export type LeanOnly = {
  mergePermission?: { caller: string; land?: string };
  localVerification?: "not-configured";
  localVerificationNote?: string;
  /** The landing step's issue backstop, when it reached a merged outcome. */
  issueClose?: IssueCloseOutcome;
  issueCloseReason?: string;
  /** An `attempts` run only: the ready verdict, its reasons and each attempt's results. */
  ready?: { verdict: ReadyVerdict; reasons: string[]; pick?: number; attempts: AttemptRow[] };
};

/** The caller's permission and the unprepared run's note, from the run record. `max` bounds the sentence. */
export function leanFields(run: LeanRun, max: number): LeanOnly {
  const landStep = newestDecided(run.steps, "land")?.outcome;
  const land = landStep?.reason;
  const ready = readyFromLog(run.steps);
  return {
    ...(ready === undefined
      ? {}
      : {
          ready: {
            verdict: ready.verdict,
            reasons: ready.reasons.map((r) => redactClip(r, max)),
            ...(ready.record.pick === undefined ? {} : { pick: ready.record.pick }),
            attempts: ready.record.rows,
          },
        }),
    ...(isUnprepared(run.steps)
      ? { localVerification: "not-configured" as const, localVerificationNote: UNPREPARED_SENTENCE }
      : {}),
    ...(landStep?.issueClose === undefined
      ? {}
      : {
          issueClose: landStep.issueClose,
          ...(landStep.issueCloseReason === undefined
            ? {}
            : { issueCloseReason: landStep.issueCloseReason }),
        }),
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
