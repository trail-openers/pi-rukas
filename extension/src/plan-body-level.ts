/**
 * plan-body-level — how one compacted issue-body CANDIDATE is assembled, and what
 * makes it still a contract.
 *
 * `plan-body-budget.ts` owns the byte budget and the two arms (fits, or the reason it
 * refused). This module owns the other question the shed asks: given the drafted text
 * and a criteria count, what are the LINES of the description the transport would
 * receive, and is that description still something a reader of the ticket alone can
 * call a contract?
 *
 * Two rules the shape enforces:
 *
 *   1. **The contract parts are never droppable.** The `pi-spec v1` block, the kept
 *      criteria and the pointer line go in whatever else the level sheds; the scope
 *      section is the one part a reader can do without, so it is the first thing an
 *      over-tight budget drops.
 *   2. **The pointer states what actually moved, and only when something did.** The
 *      count and the bullets the section carries are two readings of one slice, taken
 *      at THIS level, so a shed that stopped at one kept criterion cannot state that
 *      five moved — or that zero did.
 *
 * The pointer line is written here, after every other part is chosen, so nothing
 * downstream can trim it: it is the only thing telling a reader of the description
 * alone that the full text is a comment carrying a fixed marker.
 */
import { criteriaBullets, criteriaOf, sectionOf, specBlockOf } from "./plan-body-readers.ts";
import {
  type BlockFits,
  type LevelParts,
  levelIsContract as shedLevelIsContract,
} from "./plan-body-shed.ts";

/**
 * Shrinks a block's `criteria` field to the ceiling the shed currently allows. Read
 * LAZILY — the shed lowers that ceiling one criterion at a time as it walks, so a fitter
 * handed a number captured before the walk would rebuild every level at the widest ceiling
 * and the narrowing would never reach the bytes.
 */
export type BlockFitter = (block: string) => string;

/**
 * The criteria a compacted body's block may carry at its widest — the cap the shed
 * narrows from, and the number a row compares a kept count against.
 */
export const COMPACT_CRITERIA_MAX = 5;

/**
 * The description a compact body ends with: where the rest of the text is.
 *
 * The count states what actually moved, and drops the clause when nothing did: a body
 * that kept every drafted criterion (five or fewer) and is compacted only for its scope
 * and tail sections must not read as "0 acceptance criteria are there" — a reader would
 * conclude the comment holds no contract, and the comment does hold the whole drafted
 * text. The section is what was dropped, so the section is what the pointer names.
 */
export function pointerLine(criteriaMoved: number, marker: string): string {
  const movedClause =
    criteriaMoved > 0
      ? `${String(criteriaMoved)} acceptance criteria and the remaining sections are there.`
      : "the remaining sections are there.";
  return `_[pi-rukas: the full spec is the issue's first comment, marked \`${marker}\`; ${movedClause}]_`;
}

/**
 * The criteria section a compact body keeps — the first `kept` bullets, verbatim.
 *
 * The bullets the body keeps and the criteria the pointer counts are the same slice of
 * the same filter, so the number the body states is the number the section dropped. When
 * the body carries no criteria at all there is no section to keep: an empty one would be
 * a heading that promises a contract nobody wrote.
 */
export function criteriaSection(body: string, kept: number, moved: number): string {
  const bullets = criteriaBullets(body).slice(0, Math.min(kept, COMPACT_CRITERIA_MAX));
  if (bullets.length === 0) return "";
  const note =
    moved > 0
      ? `\n\n_${String(moved)} further acceptance criteria are in the issue's first comment._`
      : "";
  return `## Acceptance criteria\n\n${bullets.map((l) => l.trim()).join("\n")}${note}`;
}

/**
 * The parts a compact description carries, in the order they appear.
 *
 * Assembled by the caller's `fitBlock` rather than a copy of one: what makes a block
 * still a block is the budget module's state (its live ceiling), and a second fitter
 * here would be a second source of truth for it.
 */
export function levelPartsOf(fitBlock: BlockFitter): LevelParts {
  return (body, marker, kept) => {
    const all = criteriaOf(body);
    const keptCount = Math.min(all.length, kept);
    const moved = all.length - keptCount;
    return [
      specBlockOf(body, fitBlock),
      sectionOf(body, "## Context & motivation"),
      criteriaSection(body, keptCount, moved),
      pointerLine(moved, marker),
    ].filter((p) => p.trim() !== "");
  };
}

/**
 * The two tests one level must pass before it may be handed over as the description.
 *
 * Thin over `plan-body-shed`'s predicate, supplied here with this module's own reading
 * of "still a block": the shed asks shape and criterion together because an emptied
 * `"criteria":[]` is a fitting shape, and shape alone is what let an emptied contract be
 * filed the first time.
 */
export function levelIsContract(
  description: string,
  draftedHadBlock: boolean,
  blockFits: BlockFits,
): boolean {
  return shedLevelIsContract(description, draftedHadBlock, blockFits);
}
