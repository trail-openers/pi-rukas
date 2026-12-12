/**
 * plan-body-shed — the levels one compact description is shed through.
 *
 * Split out of `plan-body-budget.ts` at the level-assembler seam (AGENTS.md §12): the
 * budget module decides WHAT may be filed and how big it may be; this module answers
 * what a candidate description IS at a given level, and whether that level is still a
 * CONTRACT the shed may hand over. Both sheds — the first send and the retried create —
 * walk the ONE level sequence here, so they cannot drift apart on what a level contains,
 * what its pointer line counts, or where its floor sits.
 *
 * A level is one `kept` count and its two candidates: with the scope section, and with
 * the scope section dropped (the one part a reader can do without). The block's ceiling
 * is lowered alongside `kept` because the description and the machine block are ONE
 * contract: the block can never hold more criteria than the section beside it.
 *
 * The sequence is LAZY, and that is load-bearing rather than a style choice: the
 * block's criteria are trimmed by the fitter the budget module supplies, which reads
 * the live ceiling the step before it lowered. Assembling every level up front would
 * fit them all against one ceiling and hand the caller twelve descriptions whose blocks
 * all carry the widest level's criteria.
 */
import { COMPACT_CRITERIA_MAX, type LevelParts, levelIsContract } from "./plan-body-level.ts";
import { criteriaOf } from "./plan-body-readers.ts";

/** The provenance lines `provenanceWrapper` took off the drafted body. */
export interface Wrapper {
  first: string;
  last: string;
  note: string;
}

/** One shed candidate: the assembled description, and what its pointer counts. */
export interface ShedLevel {
  /** The description as the transport would receive it — wrapper and disclosures on. */
  description: string;
  /** How many criteria this level dropped from the section. */
  criteriaMoved: number;
}

/** Put the provenance lines back where the drafted body had them. */
export function wrapAround(wrap: Wrapper, inner: string): string {
  const head = wrap.first === "" ? "" : `${wrap.first}\n\n`;
  // The note goes back BELOW the marker line — the position the drafter put it
  // in — because the marker is the last line of the description proper and a
  // disclosure appended after it belongs after it too.
  const tail =
    wrap.last === "" ? "" : `\n\n${wrap.last}${wrap.note === "" ? "" : `\n\n${wrap.note}`}`;
  return `${head}${inner}${tail}`;
}

/**
 * The two tests one level must pass to be a description the shed may hand over — the
 * leaf's predicate, re-exported so a caller of the shed asks the SAME test the level
 * assembler answers to, never a second copy of it.
 */
export { levelIsContract } from "./plan-body-level.ts";

/**
 * The shed's levels, widest first, each assembled as the walk reaches it.
 *
 * The moved count is taken from the same `criteriaOf` slice the criteria section is
 * built from — the number the pointer states and the bullets the section carries are
 * two readings of one filter — counted at THIS level rather than at the widest one: a
 * shed that stopped at one kept criterion must not state that one criterion moved when
 * five did. Bounded by the DRAFTED count, not the cap: a body that carried three
 * criteria dropped none of them when the shed narrowed to four.
 */
export function* shedLevels(
  inner: string,
  marker: string,
  wrap: Wrapper,
  scope: string,
  partsOf: LevelParts,
  lowerCeiling: (to: number) => number,
): Generator<ShedLevel> {
  const drafted = criteriaOf(inner).length;
  for (let kept = COMPACT_CRITERIA_MAX; kept >= 0; kept -= 1) {
    const moved = Math.max(0, drafted - Math.min(kept, drafted));
    lowerCeiling(kept);
    const parts = partsOf(inner, marker, kept);
    for (const candidate of [parts, parts.filter((p) => p !== scope)]) {
      yield { description: wrapAround(wrap, candidate.join("\n\n")), criteriaMoved: moved };
    }
  }
}
