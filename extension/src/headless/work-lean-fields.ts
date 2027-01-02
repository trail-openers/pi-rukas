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
 * stated nothing and never reached `land`. `issueClose` carries the landing's post-merge issue outcome.
 * `localVerification` and its sentence: only on an unprepared run (`lean-unprepared.ts`), from what `ready` recorded. */
export type LeanOnly = {
  /** The post-merge issue close outcome, when the landing step recorded one. */
  issueClose?: IssueCloseOutcome;
  issueCloseReason?: string;
  mergePermission?: { caller: string; land?: string };
  localVerification?: "not-configured";
  localVerificationNote?: string;
  /** An `attempts` run only: the ready verdict, its reasons and each attempt's results. */
  ready?: { verdict: ReadyVerdict; reasons: string[]; pick?: number; attempts: AttemptRow[] };
};

/** The caller's permission and the unprepared run's note, from the run record. `max` bounds the sentence. */
export function leanFields(run: LeanRun, max: number): LeanOnly {
  const landOutcome = newestDecided(run.steps, "land")?.outcome;
  const land = landOutcome?.reason;
  const issueClose = landOutcome?.issueClose;
  const ready = readyFromLog(run.steps);
  return {
    ...(issueClose === undefined
      ? {}
      : {
          issueClose,
          ...(landOutcome?.issueCloseReason === undefined
            ? {}
            : { issueCloseReason: redactClip(landOutcome.issueCloseReason, max) }),
        }),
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
