/**
 * lens-review-reask — the one lane a round re-dispatches, never the round (#2943).
 *
 * A lens whose child was ENDED while it was working — by the repeated-message
 * bound or by a run bound — leaves the round incomplete, and the loop's answer to
 * an incomplete round was always the same: re-run all six children. Measured in the
 * field that is ~40 minutes and ~40M tokens spent to re-judge five lanes whose
 * verdicts were already in hand, because the sixth held one sentence while its
 * tools kept running. The bound is what makes that re-run the wrong instrument:
 * the other five children did the same work twice and the stalled lane was asked
 * to do it again from nothing, in the same shape that stalled it.
 *
 * So the round asks the stalled lane ONCE, itself, before the verdict is computed.
 * Which is the shape the adversarial loop already uses for the same defect
 * (`reaskRoundOnce` in `adversarial-verdict-reask.ts`: one ask, on the reviewer's
 * own session, because a reviewer that wrote its report did the review). Here there
 * is no session to resume — a bounded child is dead — so the ask is a fresh spawn
 * of that one lens, and the two rules that make it cheap rather than a second round:
 *
 *   - **The findings already filed are the ask's prior.** A lens that reported
 *     three findings before it was ended is told what it reported, so the ask
 *     completes the review instead of redoing it, and a re-ask that stalls again
 *     still leaves those findings in the round.
 *   - **One ask per round, and only for the lanes a bound ended.** A lane that
 *     crashed, was refused by its provider, or returned silence has a cause an
 *     identical re-spawn would reproduce; a bounded lane's cause was TIME, which
 *     a bounded re-spawn does not repeat. Lanes the retry loop already exhausted
 *     are in that class too — the loop spent its `MAX_LENS_ATTEMPTS` on them.
 *
 * The ask's own cost is bounded twice over: it carries the round's per-lens bound
 * and the diff-scaled turn ceiling as before, and its window is the round's
 * remaining wall clock (`askWindowMs`), so a re-ask cannot buy a second full bound
 * out of a round that has already spent one. Its result simply replaces the lane
 * it came from; every other lane keeps the verdict its child signed.
 */

import type { Finding, LensRunResult } from "./lens-review-types.ts";

/** Was this lane ended while it was WORKING, by a bound rather than by a fault?
 *  The single predicate that decides whether a lane is worth asking again. */
export function boundedLane(r: LensRunResult): boolean {
  return r.boundedPartial !== undefined;
}

/** The lanes one re-dispatch is owed: a lane whose child a bound ended, that
 *  reviewed nothing (no summary) and has no findings to show for itself. A bounded
 *  lane that DID write a closing summary, or filed findings, reviewed what it saw —
 *  the round keeps it and spends nothing on it. */
export function lanesToReask(lensResults: readonly LensRunResult[]): LensRunResult[] {
  return lensResults.filter((r) => boundedLane(r) && !r.ok && r.findings.length === 0);
}

/** One ask's window, ms: what the round's wall clock still leaves, floored at a
 *  minute so a round that has spent its budget still asks in time to be ended
 *  cleanly rather than at the spawn's backstop. `roundBudgetMs` is the bound the
 *  round armed its children with; `elapsedMs` is what the first pass took. */
export function askWindowMs(
  roundBudgetMs: number | undefined,
  elapsedMs: number,
): number | undefined {
  if (roundBudgetMs === undefined) return undefined;
  return Math.max(60_000, roundBudgetMs - elapsedMs);
}

/** The findings the ask must not re-file, as the prompt sees them. */
export function keepClause(findings: readonly Finding[]): string | undefined {
  if (findings.length === 0) return undefined;
  const rows = findings.map(
    (f) =>
      `- ${f.severity} ${f.path}${f.line === undefined ? "" : `:${String(f.line)}`}: ${f.title}`,
  );
  return `## Already reported by your first pass — do NOT report these again\n${rows.join(
    "\n",
  )}\n\nYour first pass was stopped before it finished. Report everything ELSE you have evidence for, then end. If the review is complete, say so in one line and end.`;
}

/** The lane as the re-ask leaves it: the ask's row, attributed to the original
 *  lane, with the findings the first pass had already filed still attached. The
 *  ask's own `boundedPartial` wins when it was cut short too (it is the more recent
 *  bound), and its attempt count continues the lane's. */
export function mergeReask(original: LensRunResult, ask: LensRunResult): LensRunResult {
  const kept = ask.findings.length > 0 ? ask.findings : original.findings;
  return {
    ...ask,
    lens: original.lens,
    startMs: original.startMs,
    ms: original.ms + ask.ms,
    attempts: original.attempts + ask.attempts,
    findings: kept,
    ...(ask.boundedPartial === undefined
      ? { boundedPartial: original.boundedPartial }
      : { boundedPartial: ask.boundedPartial }),
  };
}
