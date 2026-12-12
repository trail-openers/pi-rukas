/**
 * plan-body-budget — the byte budget a filed issue BODY may carry, and the two
 * bodies a filing sends when the drafted spec is over it.
 *
 * In a self-hosted GitLab field run a proxy in front of the forge answered the
 * issue-create request with an HTML 403 page whenever the description was larger
 * than a few kilobytes, while plan bodies run to ~24 KB. The driver had no notion
 * of a body budget: it sent the whole spec, the proxy refused it, and the run —
 * eight to fifty minutes of investigation — ended in a generic create error with
 * the drafted spec discarded. The character-counted gate that already exists
 * (`FORGE_BODY_MAX`, `validateFinalSpec`) measures something else — what the
 * forge's own field limit allows, in characters — and keeps that meaning
 * untouched. This is the byte ceiling the TRANSPORT (the forge, or a proxy in
 * front of it) tolerates, and a body over it is filed compact with the full text
 * as the issue's first comment.
 *
 * Three rules the shape enforces:
 *
 *   1. **Counted in UTF-8 bytes.** The refusal is about bytes on the wire, not
 *      characters: a CJK body costs three bytes a character, so a character-counted
 *      budget would wave a 3×-oversized body straight back into the refusal.
 *   2. **The body stays the contract.** The `pi-spec v1` block and the first
 *      {@link COMPACT_CRITERIA_MAX} acceptance criteria are ALWAYS in the body —
 *      they are what lean's engine parses — whatever else the overflow carries. A
 *      compaction that moved the block would file a ticket that reads as having no
 *      contract.
 *   3. **The overflow states its own size.** The compact body says how many
 *      criteria moved to the comment and names the comment's marker, so a reader of
 *      the description alone knows bytes are missing and where they are.
 *
 * The marker is ONE constant (`overflowMarker` in `forge-overflow.ts`) and the read
 * that reassembles the text behind it is ONE read per forge (`Forge.issueText`), so
 * the comment is never a second source of truth.
 */
import { MAX_CRITERIA } from "./pi-spec-map.ts";
import {
  criteriaBullets,
  criteriaOf,
  provenanceWrapper,
  sectionOf,
  specBlockOf,
} from "./plan-body-readers.ts";
import { neutraliseFenceInfo } from "./plan-pi-spec-fences.ts";
import { PI_SPEC_OVERFLOW_INFO } from "./plan-pi-spec.ts";
import { trace } from "./trace.ts";
/**
 * The documented default: the most UTF-8 BYTES the plan driver puts in an issue
 * description.
 *
 * 4000 sits under the ~4.5 KB the field run's proxy began refusing at, so a
 * default filing clears a proxy of that class without the operator configuring
 * anything. It is a transport budget, not the forge's field limit: the character
 * gate (`FORGE_BODY_MAX`) is what guards the latter and still runs unchanged.
 */
export const DEFAULT_PLAN_BODY_BYTES = 4000;

/** The environment override's name; read per call, like every other knob seam. */
export const PLAN_BODY_BYTES_ENV = "PI_ENSEMBLE_PLAN_BODY_BYTES";

/**
 * The most acceptance criteria the compact body keeps. Five is what a 4 KB
 * description carries alongside the spec block, the scope section and the pointer
 * line; the rest travel in the full-text comment and the body says how many.
 *
 * The cap is a property of the COMPACT description, not of a drafted spec: an
 * under-budget body is filed whole and keeps every criterion the drafter wrote, so
 * nothing here trims text the operator reviewed.
 */
export const COMPACT_CRITERIA_MAX = 5;

/**
 * The criteria a compacted body's `pi-spec v1` block carries.
 *
 * The block is what lean's engine parses, and the criteria put it in the BODY
 * whatever the overflow carries — so it can never hold more criteria than the
 * description section beside it. `MAX_CRITERIA` (12, `pi-spec-map.ts`) is what a
 * drafted block may carry today and nothing caps it lower, which is how a filed
 * ticket could end up with a block of 10 and a description of 5: two contracts on
 * one issue, agreeing only by luck. A block over the ceiling is rebuilt from its
 * own first five, so the description and the machine block are one contract.
 *
 * It is a `let`, not a `const`, because the byte budget can force it lower: when
 * even the smallest legitimate contract will not fit the description, the block's
 * criteria are shed one at a time below this ceiling (`fitToBudget`) rather than a
 * description over the budget is filed. Five is what a 4 KB description carries
 * alongside the scope section; a 200-byte budget cannot, and a budget that small is
 * what an operator sets with `PI_ENSEMBLE_PLAN_BODY_BYTES`.
 */
export let compactBlockCriteriaMax = COMPACT_CRITERIA_MAX;

/** The criteria a compacted block may carry, as the byte budget allowed it. */
export function blockCriteriaCeiling(): number {
  return compactBlockCriteriaMax;
}

/** Narrow the block's ceiling for one compaction pass; returns the prior value. */
function lowerBlockCeiling(to: number): number {
  const prior = compactBlockCriteriaMax;
  compactBlockCriteriaMax = to;
  return prior;
}

/**
 * The ceiling a DRAFTED block may carry at all (`pi-spec-map.ts`), exported so a
 * row can name what the drafter was allowed rather than restate it as a literal.
 */
export const DRAFTED_BLOCK_CEILING = MAX_CRITERIA;

/**
 * The block's criteria field shrunk to the cap, every other field carried through.
 *
 * A block already under the cap is returned UNCHANGED: the compact path never
 * re-renders a contract the drafter wrote. A block whose JSON cannot be read is
 * also returned unchanged — a compaction that rewrote bytes it could not parse
 * would be inventing a contract rather than trimming one.
 */
function fitBlock(block: string): string {
  const at = block.indexOf("```pi-spec v1");
  if (at < 0) return block;
  const open = block.indexOf("\n", at);
  const close = block.indexOf("\n```", open + 1);
  if (open < 0 || close < 0) return block;
  let parsed: unknown;
  try {
    parsed = JSON.parse(block.slice(open + 1, close));
  } catch {
    return block;
  }
  // Only a JSON OBJECT is a block this may rewrite: an array or a scalar carrying a
  // `criteria` field is not a contract, and spreading one would invent a shape.
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return block;
  const criteria = (parsed as { criteria?: unknown }).criteria;
  if (!Array.isArray(criteria) || criteria.length <= compactBlockCriteriaMax) return block;
  const kept = JSON.stringify({
    ...parsed,
    criteria: criteria.slice(0, compactBlockCriteriaMax),
  });
  return `${block.slice(0, open + 1)}${kept}${block.slice(close)}`;
}

/**
 * The full spec as it TRAVELS to the overflow comment: same bytes, neutralised fence.
 *
 * The comment must not open a second live `pi-spec v1` block — lean counts blocks over
 * the body AND the comments, so a compacted ticket whose comment still carries one is
 * not ready until somebody hand-edits it. The rewrite is the fence's INFO STRING and
 * nothing else (`PI_SPEC_OVERFLOW_INFO`), so every criterion, every byte of the
 * problem and the whole fenced run survive; what stops being a contract is the label,
 * not the content. The reassembly (`Forge.issueText`) puts the same bytes back in
 * front of a reader, and the block it reassembles is no longer counted — which is the
 * point: after a compaction the body's block is the ONE contract in front of the
 * counter.
 *
 * The label is `PI_SPEC_OVERFLOW_INFO` from `plan-pi-spec.ts`, and this module's only
 * import of the plan-spec layer is that ONE constant — so there are no two spellings
 * of the label to drift.
 */
export function overflowSpecText(full: string): string {
  // The info string the counter matches (`SPEC_INFO` in `lean/spec.ts`), spelled here
  // because this module's only import of the plan-spec layer is the label it renames TO.
  return neutraliseFenceInfo(full, "pi-spec v1", PI_SPEC_OVERFLOW_INFO);
}

/** The UTF-8 bytes of a string — the unit every budget in this module counts. */
export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/**
 * The byte budget in force. `PI_ENSEMBLE_PLAN_BODY_BYTES` overrides the default;
 * anything that is not a positive integer is ignored (traced), because a knob that
 * silently became `NaN` would make every body over-sized and compact every filing.
 */
export function planBodyBytes(): number {
  const raw = process.env[PLAN_BODY_BYTES_ENV];
  if (raw === undefined || raw.trim() === "") return DEFAULT_PLAN_BODY_BYTES;
  const n = Number(raw);
  if (Number.isSafeInteger(n) && n > 0) return n;
  trace(
    `plan-body-budget: ${PLAN_BODY_BYTES_ENV}="${raw}" is not a positive integer — using the ${DEFAULT_PLAN_BODY_BYTES}-byte default`,
  );
  return DEFAULT_PLAN_BODY_BYTES;
}

/** Does `body` fit the budget? The whole rule, spelled once, counted in bytes. */
export function bodyNeedsCompaction(body: string, maxBytes = planBodyBytes()): boolean {
  return utf8Bytes(body) > maxBytes;
}

/** The bullet's text, with the marker and surrounding whitespace stripped. */

/** The bullet lines of the criteria section, in order, with their markers intact. */

/** Every `## ` section of the body, in order, heading included. */

/** The heading line of a section, and every line under it. */

/**
 * The compact body's acceptance-criteria section: the first `kept` bullets, verbatim.
 *
 * The kept bullets are the section's OWN lines — the drafter's markdown survives
 * compaction (a `*` bullet stays a `*` bullet) — so the section a reader sees is a
 * PREFIX of the section the operator reviewed, never a paraphrase of it. The
 * criteria the body keeps and the criteria the pointer counts are the same slice of
 * the same filter, so the number the body states is the number the section dropped.
 * When the body carries no criteria at all there is no section to keep: an empty one
 * would be a heading that promises a contract nobody wrote.
 */
function criteriaSection(body: string, kept: number, moved: number): string {
  const bullets = criteriaBullets(body).slice(0, Math.min(kept, COMPACT_CRITERIA_MAX));
  if (bullets.length === 0) return "";
  const note =
    moved > 0
      ? `\n\n_${String(moved)} further acceptance criteria are in the issue's first comment._`
      : "";
  return `## Acceptance criteria\n\n${bullets.map((l) => l.trim()).join("\n")}${note}`;
}

/**
 * The pointer line the compact body ends with.
 *
 * Written by THIS module after every other part is chosen, so nothing downstream
 * can trim it, and it is the only thing telling a reader of the description alone
 * that the full text is a comment carrying a fixed marker.
 *
 * The count states what actually moved, and drops the clause when nothing did: a
 * body that kept every drafted criterion (five or fewer) and is compacted only for
 * its scope and tail sections must not read as "0 acceptance criteria are there" —
 * a reader would conclude the comment holds no contract, and the comment does hold
 * the whole drafted text. The section is what was dropped, so the section is what
 * the pointer names.
 */
function pointerLine(criteriaMoved: number, marker: string): string {
  const movedClause =
    criteriaMoved > 0
      ? `${String(criteriaMoved)} acceptance criteria and the remaining sections are there.`
      : "the remaining sections are there.";
  return `_[pi-rukas: the full spec is the issue's first comment, marked \`${marker}\`; ${movedClause}]_`;
}

/**
 * The parts a compact description carries, in the order they appear.
 *
 * The contract parts are NEVER droppable: the `pi-spec v1` block, the first five
 * criteria and the pointer line are what AC11 puts in the body whatever the
 * overflow carries. The scope section is the one part a reader can do without, so it
 * is the first thing an over-tight budget sheds; a description that could not carry
 * the pointer would file a ticket whose contract lives only in a comment nobody told
 * the reader about.
 */
function compactParts(body: string, marker: string, kept: number): string[] {
  const all = criteriaOf(body);
  const keptCount = Math.min(all.length, kept);
  const moved = all.length - keptCount;
  return [
    specBlockOf(body, fitBlock),
    sectionOf(body, "## Context & motivation"),
    criteriaSection(body, keptCount, moved),
    pointerLine(moved, marker),
  ].filter((p) => p.trim() !== "");
}

/** The criteria a compacted body's block may carry at its widest. */
export const COMPACT_BLOCK_CRITERIA_MAX = COMPACT_CRITERIA_MAX;

/**
 * The bytes the compact body MUST carry, before the budget is refused.
 *
 * A description is not merely small: it is small and still a contract. Once the
 * shed below has taken the scope section, every criterion it can take, and the
 * block down to nothing, the parts left are the pointer line, the criteria heading,
 * the block's heading and fences, and the wrapper's own lines. If even those will
 * not fit, the caller's budget is not a description budget, and filing text that
 * large anyway is what the lens found — the transport refuses the over-budget bytes
 * and the retry is refused for the same reason. So the budget is refused, honestly
 * and measurably, rather than exceeded.
 */
export const MINIMUM_COMPACT_BODY_BYTES = 240;

/** Why one compaction refused to produce a description. */
export interface BudgetRefusal {
  /** The smallest description this module can honestly assemble, in bytes. */
  minimumBytes: number;
  /** The budget it did not fit. */
  budgetBytes: number;
}

/** The bytes of an over-narrow budget, in the arm no caller may file. */
export interface FiledBodiesTooLarge extends BudgetRefusal {
  /** The description this module refuses to hand over: nothing. */
  body?: undefined;
  /** Nothing fits, so there is no overflow either — the caller files nothing. */
  overflow?: undefined;
  criteriaMoved: 0;
}

/** What one filing sends: the description, and the full text for its first comment. */
export interface FiledBodiesFits {
  /** The description the create call carries — always within the budget, in BYTES. */
  body: string;
  /** The full spec, when the whole text did not fit and travels as the first comment. */
  overflow?: string;
  /** How many acceptance criteria moved from the body to the comment. */
  criteriaMoved: number;
}

/** What a compaction answers: a description within the budget, or the reason it refused. */
export type FiledBodies = FiledBodiesFits | FiledBodiesTooLarge;

/**
 * The two bodies one filing sends.
 *
 * Under the budget the input is filed UNCHANGED — the compact path must not
 * re-render a body the operator reviewed, which is why the unchanged arm returns
 * the same string rather than a rebuilt one. Over it, the description keeps the
 * spec block, the first {@link COMPACT_CRITERIA_MAX} criteria, the Context &
 * motivation section (the scope) and the pointer line, and the WHOLE drafted text
 * becomes the comment — never a cut-down copy, so a reader of the ticket can
 * recover every byte the drafter wrote.
 *
 * The compact body is assembled from the spec block, the scope section, the kept
 * criteria and the pointer line; when even that does not fit, the ONE part a reader
 * can do without — the scope section — is dropped, and the block, the criteria and
 * the pointer remain: AC11 puts those three in the body whatever the overflow
 * carries. Any provenance wrapper the drafted body carried is put back WHOLE around
 * the result (`provenanceWrapper`): those two lines are the body's attribution, and
 * they are the one part of a filing no compaction may touch.
 */
export function planFiledBodies(
  body: string,
  marker: string,
  maxBytes = planBodyBytes(),
): FiledBodies {
  if (!bodyNeedsCompaction(body, maxBytes)) return { body, criteriaMoved: 0 };
  // The wrapper comes off before the parts are chosen and goes back after, so the
  // block/section readers see the drafted body's own structure and the assembled
  // description cannot lose its first and last lines to the byte cut.
  const wrap = provenanceWrapper(body);
  const scope = sectionOf(wrap.inner, "## Context & motivation");
  const criteriaMoved = criteriaOf(wrap.inner).slice(COMPACT_CRITERIA_MAX).length;
  // The shed, in the order a reader can spare it: the scope section first (the one
  // part AC11 does not require in the body), then the block's criteria and the kept
  // criteria together, one at a time, down to a block with no criteria at all. Each
  // step rebuilds the description and measures the ASSEMBLED bytes — wrapper and
  // disclosures included — because the estimate the parts join to is exactly the
  // number the transport measures, and the round-1 defect was a shed whose estimate
  // did not include what it wrapped.
  const priorCeiling = compactBlockCriteriaMax;
  try {
    for (let kept = COMPACT_CRITERIA_MAX; ; kept -= 1) {
      lowerBlockCeiling(kept);
      const parts = compactParts(wrap.inner, marker, kept);
      for (const candidate of [parts, parts.filter((p) => p !== scope)]) {
        const assembled = wrapAround(wrap, candidate.join("\n\n"));
        if (utf8Bytes(assembled) <= maxBytes) {
          return { body: assembled, overflow: overflowSpecText(body), criteriaMoved };
        }
      }
      // A block with no criteria and no criteria section is the smallest description
      // this module can assemble; below that it would be a pointer with no contract.
      if (kept === 0) break;
    }
  } finally {
    compactBlockCriteriaMax = priorCeiling;
  }
  // The budget cannot hold a description that is still a contract. Refusing here is
  // the honest arm: a description over the budget is what the transport refuses, and
  // a retry of the same bytes is refused for the same reason — the operator is owed
  // the two numbers, not a filing that cannot land.
  trace(
    `plan-body-budget: no description fits ${String(maxBytes)} bytes (the smallest honest one is ${String(MINIMUM_COMPACT_BODY_BYTES)}) — the filing is refused rather than filed over budget`,
  );
  return {
    minimumBytes: MINIMUM_COMPACT_BODY_BYTES,
    budgetBytes: maxBytes,
    criteriaMoved: 0,
  };
}

/**
 * The SMALLEST description this module can assemble, with no refusal arm.
 *
 * The one call a refused create is retried with. `planFiledBodies` answers a budget it
 * cannot honour with a refusal — right for a filing, wrong for a retry: the caller is
 * already holding a body the transport refused and cannot be told "nothing fits". So
 * this asks the same shed for its best description, and the full drafted text is the
 * overflow comment either way — the contract the description stopped carrying is still
 * on the ticket.
 *
 * The floor is not unconditional: the shed walks the levels from the WIDEST and stops
 * at the first whose assembled description still carries a fitting `pi-spec v1` block
 * within the caller's byte budget. A description with no block is a pointer line, and a
 * pointer line is not a contract — so where NO level can carry the block inside the
 * budget (or the body carries no block, or no criteria section, to compact toward), the
 * retry re-sends the ORIGINAL description beside the same overflow comment: the same
 * pair the first send carried, which is what the report says happened.
 *
 * When the first send was ALREADY a compact + overflow pair, the retry re-sends that
 * pair — one level of compaction is all the criteria offer, and a second would be a
 * guess that costs a duplicate issue.
 */
export function compactBodies(
  body: string,
  marker: string,
  maxBytes = planBodyBytes(),
): FiledBodiesFits {
  // The same shed `planFiledBodies` runs, but stopped at the first level that still
  // answers a CONTRACT rather than taken to its bottom: the scope section goes first
  // (the one part AC11 does not require in the body), then the block's criteria and the
  // kept criteria together, one at a time. `fitBlock` is what decides the block is
  // still a block — a rebuilt block that no longer round-trips is not a fitting one.
  if (specBlockOf(body, fitBlock) === "" || criteriaOf(body).length === 0) {
    // Nothing to compact toward: the shed's floor would be a pointer line, and the
    // transport refused the ORIGINAL bytes, so a pointer is both a lost contract and
    // no answer to the refusal. The retry is the same pair, and the report says so.
    // The comment is still the neutralised copy — every overflow travels neutralised.
    return { body, overflow: overflowSpecText(body), criteriaMoved: 0 };
  }
  const wrap = provenanceWrapper(body);
  const scope = sectionOf(wrap.inner, "## Context & motivation");
  const criteriaMoved = criteriaOf(wrap.inner).slice(COMPACT_CRITERIA_MAX).length;
  const priorCeiling = compactBlockCriteriaMax;
  try {
    for (let kept = COMPACT_CRITERIA_MAX; kept >= 0; kept -= 1) {
      lowerBlockCeiling(kept);
      const parts = compactParts(wrap.inner, marker, kept);
      for (const candidate of [parts, parts.filter((p) => p !== scope)]) {
        const assembled = wrapAround(wrap, candidate.join("\n\n"));
        // The level is returned, not discarded: this is the widest description that
        // still fits, which is why the retry keeps the most contract it can.
        if (fitsBlock(assembled) && utf8Bytes(assembled) <= maxBytes) {
          return { body: assembled, overflow: overflowSpecText(body), criteriaMoved };
        }
      }
    }
  } finally {
    compactBlockCriteriaMax = priorCeiling;
  }
  // No level fits a block inside the budget. The shed's floor is a pointer line, and a
  // pointer line is never filed as a contract, so the retry re-sends the text the
  // transport refused — the same pair, and the report names it as such. The pair it
  // re-sends is the pair the first send owed, neutralised overflow included.
  trace(
    `plan-body-budget: no compact description of ${String(utf8Bytes(body))} bytes carries the pi-spec block within ${String(maxBytes)} — the retry re-sends the original description`,
  );
  return { body, overflow: overflowSpecText(body), criteriaMoved };
}

/**
 * Does this description still carry a block the engine can read back?
 *
 * "Fitting" is the same test `fitBlock` applies to a block it is asked to shrink: the
 * JSON parses to an OBJECT whose `criteria` is an array at or under the live ceiling —
 * the shape `fitBlock` produces. An empty array is a fitting block (a block whose
 * criteria all moved is still the contract's problem statement and verdict fields),
 * whereas an array that survived the shed over the ceiling, a non-object block, or a
 * description with no fence at all is not.
 */
function fitsBlock(description: string): boolean {
  const block = specBlockOf(description, (b) => b);
  if (block === "") return false;
  const at = block.indexOf("```pi-spec v1");
  const open = block.indexOf("\n", at);
  const close = block.indexOf("\n```", open + 1);
  if (at < 0 || open < 0 || close < 0) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(block.slice(open + 1, close));
  } catch {
    return false;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
  const criteria = (parsed as { criteria?: unknown }).criteria;
  return Array.isArray(criteria) && criteria.length <= compactBlockCriteriaMax;
}

/**
 * Put the provenance lines back where the drafted body had them: the italic line
 * first, the marker last, and any disclosure the drafter appended after the marker
 * below it. The marker is the last line of the description PROPER and a disclosure is
 * something said after it, so the two never swap places; under the budget the body is
 * returned UNCHANGED, so this function's only job is to rebuild what the compact path
 * assembled.
 */
function wrapAround(wrap: { first: string; last: string; note: string }, inner: string): string {
  const head = wrap.first === "" ? "" : `${wrap.first}\n\n`;
  // The note goes back BELOW the marker line — the position the drafter put it
  // in — because the marker is the last line of the description proper and a
  // disclosure appended after it belongs after it too.
  const tail =
    wrap.last === "" ? "" : `\n\n${wrap.last}${wrap.note === "" ? "" : `\n\n${wrap.note}`}`;
  return `${head}${inner}${tail}`;
}
