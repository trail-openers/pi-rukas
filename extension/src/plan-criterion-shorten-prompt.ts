/**
 * plan-criterion-shorten-prompt — the ONE corrective ask the gap gate makes when a
 * drafted acceptance criterion is longer than the block can carry.
 *
 * The block never files a cut criterion (`placePiSpecSection` drops the whole block
 * when any bullet is over {@link PI_SPEC_CRITERION_MAX_CHARS}, because lean builds
 * and tests against the block's own text). Before that drop is the only outcome, the
 * gate asks the drafter ONCE to shorten the named criteria — one re-draft inside the
 * existing iteration budget, no new model-call type and no extra round beyond
 * `GAP_GATE_MAX_ITERATIONS`. If a criterion is still over the bound afterwards, the
 * block is dropped exactly as before.
 *
 * The bound is interpolated from the shared constant and never written as a literal:
 * the drafter's prompt and the mapper's bound cannot then disagree.
 */
import { PI_SPEC_CRITERION_MAX_CHARS } from "./plan-pi-spec.ts";
import type { PlanGap } from "./plan-types.ts";

/**
 * The gap the loop carries to `correctiveRedraft` for this ask.
 *
 * `driverInstruction` marks it as a DRAFTER instruction rather than an operator
 * decision: `renderOpenQuestions` and the round-2 carried-CRITICAL list skip it, so
 * the text below reaches only the re-draft prompt that acts on it. An instruction
 * the operator cannot act on must not file as an operator-owned open item on every
 * ticket whose ask fired, nor be carried as a CRITICAL the next round cannot resolve.
 */
export function shortenCriterionGap(offenders: { id: string; length: number }[]): PlanGap {
  const list = offenders.map((o) => `${o.id} (${o.length} chars)`).join(", ");
  return {
    severity: "CRITICAL",
    description: `pi-spec criteria ${list} cannot be carried by the spec block`,
    resolution: criterionShortenInstruction(offenders),
    driverInstruction: true,
  };
}

/** What the drafter is told, verbatim, for the ask. */
export function criterionShortenInstruction(offenders: { id: string; length: number }[]): string {
  const list = offenders.map((o) => `${o.id} (${o.length} chars)`).join(", ");
  return `Rewrite EVERY acceptance criterion the block cannot carry — ${list} — as at most ${PI_SPEC_CRITERION_MAX_CHARS} characters: keep each one a single checkable statement, drop its subordinate clauses rather than cutting it mid-sentence, and never delete one. Keep the number of criteria and every other section as drafted. Any criterion still over ${PI_SPEC_CRITERION_MAX_CHARS} characters means the ticket files without its pi-spec block.`;
}

/**
 * The one-line ask the gate prompt puts above the spec. An operator-authored
 * criterion (an ACCEPTANCE CRITERIA / OUTCOME bullet) is authority and is never
 * rewritten, so the ask names that exception rather than inviting one.
 */
export function criterionShortenAsk(offenders: { id: string; length: number }[]): string {
  return `CRITERION LENGTH: ${criterionShortenInstruction(offenders)} An operator-authored criterion is never rewritten — leave it verbatim.`;
}
