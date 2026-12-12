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
 *   3. **This module is the LEAF of the trio.** The shared cap and the three types the
 *      shed and the budget both name live here, and this module imports nothing from
 *      either of them — so the level list, its cap and its shapes have one owner and no
 *      module has to reach back into another to say what one of its own fields is.
 *
 * The pointer line is written here, after every other part is chosen, so nothing
 * downstream can trim it: it is the only thing telling a reader of the description
 * alone that the full text is a comment carrying a fixed marker.
 */
import { MAX_CRITERIA } from "./pi-spec-map.ts";
import {
  blockCriteriaTexts,
  bulletText,
  criteriaBullets,
  criteriaOf,
  sectionOf,
  specBlockOf,
} from "./plan-body-readers.ts";

/**
 * The criteria a compacted body's block may carry at its widest — the cap the shed
 * narrows from, and the number a row compares a kept count against.
 *
 * Owned here rather than in the budget module because BOTH the shed (which walks down
 * from it) and the assembler (which clamps the kept count to it) read it, and a leaf
 * must not import from a module that reads it back.
 */
export const COMPACT_CRITERIA_MAX = 5;

/**
 * The ceiling a DRAFTED block may carry at all (`pi-spec-map.ts`), exported so a row can
 * name what the drafter was allowed rather than restate it as a literal.
 */
export const DRAFTED_BLOCK_CEILING = MAX_CRITERIA;

/**
 * Shrinks a block's `criteria` field to the ceiling the shed currently allows. Read
 * LAZILY — the shed lowers that ceiling one criterion at a time as it walks, so a fitter
 * handed a number captured before the walk would rebuild every level at the widest ceiling
 * and the narrowing would never reach the bytes.
 */
export type BlockFitter = (block: string) => string;

/** Assembles one level's parts; supplied by the budget module, which owns the block fitter. */
export type LevelParts = (inner: string, marker: string, kept: number) => string[];

/** Reads a block the way the budget module's fitter reads it, ceiling and all. */
export type BlockFits = (description: string) => boolean;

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
 * The ONE predicate both sheds ask. A block that carries criteria must carry them in
 * BOTH its carriers — the machine fence and the `## Acceptance criteria` section beside
 * it — because those are one contract, and the defect this answers is a level whose
 * block was shed to `"criteria":[]` while its section kept five bullets. `blockFits` is
 * supplied by the budget module because the block's ceiling is its own state: an emptied
 * array is a fitting SHAPE (the fence still round-trips), so the shape test and the
 * criterion test are both asked, and shape alone is what let the emptied block be filed.
 *
 * `draftedHadBlock` is the DRAFTED body's shape, carried down rather than read off the
 * level. A body whose drafted text carried no fence cannot be asked to carry one: the
 * compact path adds no block a drafter never wrote, so a criteria-carrying description of
 * such a body is a filing that lands today and this floor does not take it away.
 *
 * Written against the readers rather than against `plan-body-shed`, because this module is
 * the trio's leaf: the shed imports the cap, the shapes and this predicate from here, and
 * a predicate that reached back into the shed would put the two modules in a ring.
 */
export function levelIsContract(
  description: string,
  draftedHadBlock: boolean,
  blockFits: BlockFits,
): boolean {
  if (draftedHadBlock && !blockFits(description)) return false;
  const inBlock = blockCriteriaTexts(description);
  if (draftedHadBlock && (inBlock === undefined || !inBlock.some((c) => c.trim() !== ""))) {
    return false;
  }
  return criteriaBullets(description).some((b) => bulletText(b).trim() !== "");
}
