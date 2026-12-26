/**
 * lean-direct-attempts-ready — the ready verdict of an `attempts` run, read from its step log.
 *
 * One reader for every surface that states the verdict (the PR body, the hand-back comment, the
 * headless result, the transition table), so none of them can state a different one. The rules are
 * `lean-direct-attempts.ts`.
 */
import { inert } from "./lean-derive-inert.ts";
import { type AttemptsRecord, type Ready, readyVerdict } from "./lean-direct-attempts.ts";
import { type Step, newestDecided } from "./lean/state.ts";

/** The record of a run in this mode, or `undefined` for every other run. */
export function attemptsOf(steps: readonly Step[]): AttemptsRecord | undefined {
  return newestDecided([...steps], "direct")?.outcome?.attempts;
}

/**
 * The verdict of a run in this mode, read from its step log; `undefined` for every other run. The gate
 * counts only at the head the step delivered, and `ci` only when it answered after that step.
 */
export function readyFromLog(
  steps: readonly Step[],
): (Ready & { record: AttemptsRecord }) | undefined {
  const direct = newestDecided([...steps], "direct")?.outcome;
  const record = direct?.attempts;
  if (record === undefined) return undefined;
  const gate = direct?.directVerify;
  const bound =
    direct?.kind === "delivered" &&
    gate?.verifiedHead !== undefined &&
    gate.verifiedHead === direct.directHead;
  // After the newest `direct` row, decided or not: a restarted step makes an older CI answer stale.
  const at = steps.map((s) => s.state).lastIndexOf("direct");
  const ci = newestDecided(steps.slice(at + 1), "ci")?.outcome;
  const ready = readyVerdict({
    record,
    gate: bound ? gate.verdict : "unknown",
    ...(gate === undefined ? {} : { gateReason: gate.reason }),
    ...(gate?.roster === undefined ? {} : { baseVersionRed: gate.roster.baseVersionRed }),
    ...((ci?.kind === "green" || ci?.kind === "red") && ci.ciNotRun !== true
      ? { ci: ci.kind }
      : {}),
    ...(ci?.ciNotRun === true && ci.reason !== undefined ? { ciReason: ci.reason } : {}),
  });
  // Reasons carry repository paths, and every reader prints them: made inert once, here.
  return { ...ready, reasons: ready.reasons.map(inert), record };
}

/** The head `ci` judges for a run in this mode: the one its direct step committed. */
export function attemptsHead(steps: readonly Step[]): string | undefined {
  const direct = newestDecided([...steps], "direct")?.outcome;
  return direct?.attempts === undefined ? undefined : direct.directHead;
}

/** The verdict as lines a PR body, a comment or a result prints. */
export function readyLines(ready: Ready & { record: AttemptsRecord }): string[] {
  return [
    `Ready: ${ready.verdict}`,
    ...ready.reasons.map((r) => `- ${r}`),
    ...ready.record.rows.map(
      (r) =>
        `- attempt ${String(r.n)}${r.n === ready.record.pick ? " (published)" : ""}: ${
          !r.ran
            ? "session could not run"
            : r.changed
              ? `test set ${r.sound ? "sound" : "not sound"}, passed ${String(r.passed)}, failed ${String(r.failed)}`
              : "no change"
        }, ${String(r.tokens)} output tokens, ${String(r.errors)} cross-check error(s)`,
    ),
  ];
}
