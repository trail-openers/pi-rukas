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
import { criteriaBullets } from "./plan-pi-spec-descriptor.ts";
import { PI_SPEC_CRITERION_MAX_CHARS, overLongCriteria } from "./plan-pi-spec.ts";
import type { CriterionOver } from "./plan-pi-spec.ts";
import { GATE_RESOLUTION_MARKER } from "./plan-writeback.ts";
import type { PlanGap } from "./plan-types.ts";
import { normalisedTextKey } from "./plan-validate.ts";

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

/**
 * Which over-long criteria a re-draft can LEGALLY rewrite, out of the block's
 * offenders: only the ones the drafter wrote. Two sources are never the drafter's
 * to cut, so asking about them pays a re-draft that cannot succeed —
 *
 *   - an OPERATOR bullet (a typed ACCEPTANCE CRITERIA block or a `Done when:`
 *     OUTCOME block, pooled by `operatorAcSource`) is authority and is rendered
 *     verbatim, bounded by no bound but the item ceiling;
 *   - a GATE WRITEBACK bullet — a reviewer's resolution over the bound, spliced
 *     unclipped into the section and carrying {@link GATE_RESOLUTION_MARKER} — is
 *     re-applied from the writeback map on every round, so a re-draft reproduces it
 *     byte for byte.
 *
 * The two are decided on the BULLET ITSELF — the splice marker it carries, and
 * whether its normalised text (the same key the draft's own de-dup uses) is one of
 * the operator's lines. A body whose over-long bullets are all of those kinds gets NO
 * ask: the block drops with its disclosure line, exactly as it did before the ask
 * existed, at zero cost.
 */
export function drafterRenderedOffenders(
  body: string,
  operatorAc: readonly string[],
): CriterionOver[] {
  const operator = new Set(operatorAc.map(normalisedTextKey));
  return overLongCriteria(body).filter((o) => {
    // The bullet the mapper measured, read straight out of the section: what makes a
    // bullet untouchable is its own shape, not which channel the caller fed it from.
    const bullet = criteriaBullets(body)[Number(o.id.slice(2)) - 1] ?? "";
    // A gate writeback is re-spliced from the writeback map on every round, so a
    // re-draft reproduces it byte for byte; an operator line is authority and the
    // drafter is not permitted to rewrite it.
    if (bullet.startsWith(GATE_RESOLUTION_MARKER)) return false;
    return !operator.has(normalisedTextKey(bullet));
  });
}

/**
 * The section's bullets the gate spliced in — a reviewer's resolution over the
 * bound, marked so it is never mistakable for an investigator-derived criterion.
 */
function splicedBullets(body: string): string[] {
  return criteriaBullets(body).filter((b) => b.startsWith(GATE_RESOLUTION_MARKER));
}
