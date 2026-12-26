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

/** The verdict of a run in this mode, read from its step log; `undefined` for every other run. */
export function readyFromLog(
  steps: readonly Step[],
): (Ready & { record: AttemptsRecord }) | undefined {
  const direct = newestDecided([...steps], "direct")?.outcome;
  const record = direct?.attempts;
  if (record === undefined) return undefined;
  const ci = newestDecided([...steps], "ci")?.outcome?.kind;
  return {
    ...readyVerdict({
      record,
      ...(direct?.directVerify === undefined ? {} : { gate: direct.directVerify.verdict }),
      ...(ci === "green" || ci === "red" ? { ci } : {}),
      ...(direct?.directVerify?.roster?.baseVersionRed === undefined
        ? {}
        : { baseVersionRed: direct.directVerify.roster.baseVersionRed }),
    }),
    record,
  };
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
    ...ready.reasons.map((r) => `- ${inert(r)}`),
    ...ready.record.rows.map(
      (r) =>
        `- attempt ${String(r.n)}${r.n === ready.record.pick ? " (published)" : ""}: ${
          !r.ran
            ? "session could not run"
            : r.changed
              ? `test set ${r.sound ? "sound" : "not sound"}, passed ${String(r.passed)}, failed ${String(r.failed)}`
              : "no change"
        }, ${String(r.tokens)} output tokens`,
    ),
  ];
}
