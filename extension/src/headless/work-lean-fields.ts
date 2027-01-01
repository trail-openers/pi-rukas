/**
 * headless/work-lean-fields — the fields of the result document that only `work-lean` writes.
 */
import { redactClip } from "../decision-log.ts";
import { readyFromLog } from "../lean-direct-attempts-ready.ts";
import type { AttemptRow, ReadyVerdict } from "../lean-direct-attempts.ts";
import { type ReadyPart, directReadyOf } from "../lean-ready-verdict.ts";
import { UNPREPARED_SENTENCE, isUnprepared } from "../lean-unprepared.ts";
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
  /** The ready verdict and its reasons, one shape for both direct modes. An `attempts` run adds `pick` and
   *  `attempts`; a direct run adds the `head` it is about and its `parts` (`lean-ready-verdict.ts`). */
  ready?: {
    verdict: ReadyVerdict;
    reasons: string[];
    parts?: ReadyPart[];
    head?: string | null;
    pick?: number;
    attempts?: AttemptRow[];
  };
};

/** The caller's permission and the unprepared run's note, from the run record. `max` bounds the sentence. */
export function leanFields(run: LeanRun, max: number): LeanOnly {
  const land = newestDecided(run.steps, "land")?.outcome?.reason;
  const ready = readyFromLog(run.steps);
  return {
    ...(ready === undefined
      ? directField(run, max)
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

/** A direct run's verdict, in the same shape; nothing for a run that never reached `direct`. */
function directField(run: LeanRun, max: number): LeanOnly {
  if (!run.steps.some((s) => s.state === "direct")) return {};
  const { verdict, head, parts } = directReadyOf(run);
  const shown = parts.map((p) => ({ ...p, why: redactClip(p.why, max) }));
  const reasons = shown.map((p) => `${p.part}: ${p.state}, ${p.why}`);
  return { ready: { verdict, reasons, parts: shown, head } };
}
