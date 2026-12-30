import { PI_SPEC_OVERFLOW_INFO, SPEC_INFO } from "./lean/spec.ts";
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
 *   3. **The overflow states its own size.** The compact body says how many criteria
 *      moved to the comment and names the comment's marker, so a reader of the
 *      description alone knows bytes are missing and where they are.
 *
 * The shed that trims a description is in `plan-body-shed.ts` (one level list, shared
 * by the first send and the retry); what a candidate description IS — which lines are
 * the drafter's criteria, where the block runs — is in `plan-body-readers.ts`. This
 * module owns the budget, the level PREDICATE (does a candidate still carry a
 * criterion?), and the two arms: a description within the budget, or the reason it
 * refused. The shared cap and the level/block shapes it names are owned by
 * `plan-body-level.ts` (the leaf: it imports neither of the other two) and re-exported
 * here, so the three modules form a chain and not a ring.
 *
 * The marker is ONE constant (`overflowMarker` in `forge-overflow.ts`) and the read
 * that reassembles the text behind it is ONE read per forge (`Forge.issueText`), so
 * the comment is never a second source of truth.
 */
import {
  type BlockFits,
  COMPACT_CRITERIA_MAX,
  type LevelParts,
  levelPartsOf,
} from "./plan-body-level.ts";
import { criteriaOf, provenanceWrapper, sectionOf, specBlockOf } from "./plan-body-readers.ts";
import {
  type Wrapper,
  levelIsContract as shedLevelIsContract,
  shedLevels,
} from "./plan-body-shed.ts";
import { neutraliseFenceInfo } from "./plan-pi-spec-fences.ts";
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
 * The block's criteria field shrunk to the cap, every other field carried through.
 *
 * A block already under the cap is returned UNCHANGED: the compact path never
 * re-renders a contract the drafter wrote. A block whose JSON cannot be read is
 * also returned unchanged — a compaction that rewrote bytes it could not parse
 * would be inventing a contract rather than trimming one.
 */
export function fitBlockTo(block: string, maxCriteria: number): string {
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
  if (!Array.isArray(criteria) || criteria.length <= maxCriteria) return block;
  const kept = JSON.stringify({
    ...parsed,
    criteria: criteria.slice(0, maxCriteria),
  });
  return `${block.slice(0, open + 1)}${kept}${block.slice(close)}`;
}

/** `fitBlockTo` against the ceiling the shed currently allows — read at call time. */
function fitBlockNow(block: string): string {
  return fitBlockTo(block, compactBlockCriteriaMax);
}

/** The shed's level assembly, fed this module's fitter (which owns the live ceiling). */
const levelParts: LevelParts = levelPartsOf(fitBlockNow);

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
 * The label it renames TO and the label it renames FROM are `PI_SPEC_OVERFLOW_INFO`
 * and `SPEC_INFO`, both from `lean/spec.ts` — the two spellings the counter matches,
 * read from where the counter lives, so there is no second spelling to drift.
 *
 * Fence depth is judged over this text alone. An opener it leaves alone because it is
 * quoted inside a longer fence stays inert after the reassembly only while the body in
 * front of it closes every fence it opens.
 */
export function overflowSpecText(full: string): string {
  return neutraliseFenceInfo(full, SPEC_INFO, PI_SPEC_OVERFLOW_INFO);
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

/**
 * Why the budget was refused: the measured bytes of the smallest description this filing
 * could assemble that is still a CONTRACT, against the budget it did not fit.
 *
 * The floor is the PREDICATE, not a byte constant: `levelIsContract` says what a
 * description must still carry to be one a person can review (a block with a criterion in
 * it, and the same bullets under the criteria heading), and the refusal names the measured
 * size of the narrowest level that passed it. An earlier shape carried a hard-coded 240
 * here and reported THAT when no level fitted — a number this filing had never assembled,
 * so the operator was told to raise the knob above a size no description of theirs had ever
 * had. A description over the budget is what the transport refuses, and a retry of the same
 * bytes is refused for the same reason, so the budget is refused honestly rather than
 * exceeded.
 */
export interface BudgetRefusal {
  /**
   * The MEASURED UTF-8 bytes of the smallest description this filing could assemble that
   * still carried a criterion — the figure the operator raises the knob above. On the
   * retry's arm this is the description the FIRST send carried: there is nothing left to
   * shrink, so those bytes are the refusal.
   */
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

/** The arm a retry takes when no level fits a criterion-carrying description. */
export interface CompactBodiesRefusal extends BudgetRefusal {
  /** Nothing is sent, so there is no description and no comment. */
  body?: undefined;
  overflow?: undefined;
  criteriaMoved: 0;
}

/** What a compaction answers: a description within the budget, or the reason it refused. */
export type FiledBodies = FiledBodiesFits | FiledBodiesTooLarge;

/** What a retried compaction answers: the pair to re-send, or the reason it refused. */
export type CompactBodies = FiledBodiesFits | CompactBodiesRefusal;

/**
 * Does this description still carry a block that READS BACK as a block — an object whose
 * `criteria` is an ARRAY, of any length? This is the shape half of what the shed asks, and
 * the half that is not enough on its own: `"criteria":[]` is a perfectly fitting shape,
 * which is exactly how an emptied contract got filed the first time. Exported so the test
 * can name the shape that IS accepted, rather than infer it from a refusal.
 */
export function blockIsShape(description: string): boolean {
  const block = specBlockOf(description, (b) => b);
  if (block === "") return false;
  const at = block.indexOf("```pi-spec v1");
  const open = block.indexOf("\n", at);
  const close = block.indexOf("\n```", open + 1);
  if (at < 0 || open < 0 || close < 0) return false;
  try {
    const parsed: unknown = JSON.parse(block.slice(open + 1, close));
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      Array.isArray((parsed as { criteria?: unknown }).criteria)
    );
  } catch {
    return false;
  }
}

/**
 * Does this description still carry a block the engine can read back?
 *
 * "Fitting" is the same test `fitBlock` applies to a block it is asked to shrink: the
 * JSON parses to an OBJECT whose `criteria` is an array at or under the live ceiling — the
 * shape `fitBlock` produces. An empty array is a fitting SHAPE (the fence still round-trips
 * and carries the contract's problem statement), which is why the shed asks it and the
 * criterion test as well: shape alone is what let an emptied `"criteria":[]` be filed.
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

/** The shed's floor for one body: the block test from here, the rest from the shed. */
function levelIsContract(description: string, draftedHadBlock: boolean): boolean {
  return shedLevelIsContract(description, draftedHadBlock, fitsBlock satisfies BlockFits);
}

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
  // The shed, in the order a reader can spare it: the scope section first (the one
  // part AC11 does not require in the body), then the block's criteria and the kept
  // criteria together, one at a time. Each step measures the ASSEMBLED bytes — wrapper
  // and disclosures included — because the estimate the parts join to is exactly the
  // number the transport measures, and the round-1 defect was a shed whose estimate did
  // not include what it wrapped. A level is accepted only when it still CARRIES a
  // criterion: the first-send arm had no such test, which is how a description whose
  // block read `"criteria":[]` and which carried no criteria section at all was handed
  // to the transport as a contract.
  const priorCeiling = compactBlockCriteriaMax;
  // A body whose drafted text carried no fence cannot be asked to carry one, and the
  // drafted body's shape — not a level's — is what decides that.
  const draftedHadBlock = specBlockOf(wrap.inner, (b) => b) !== "";
  let smallest: number | undefined;

  try {
    for (const level of shedLevels(
      wrap.inner,
      marker,
      wrap,
      scope,
      levelParts,
      lowerBlockCeiling,
    )) {
      const bytes = utf8Bytes(level.description);
      const contract = levelIsContract(level.description, draftedHadBlock);
      // Measured over EVERY level walked, before the budget test, so the refusal names the
      // description this body could have been filed as even when the budget sat below it —
      // which is exactly the case the operator reads.
      if (contract && (smallest === undefined || bytes < smallest)) smallest = bytes;
      if (contract && bytes <= maxBytes) {
        return {
          body: level.description,
          overflow: overflowSpecText(body),
          criteriaMoved: level.criteriaMoved,
        };
      }
    }
  } finally {
    // Restored on BOTH arms, refusal included: a shed that left the ceiling at 0 would
    // silently empty the block of every later filing in the process.
    compactBlockCriteriaMax = priorCeiling;
  }
  // The budget cannot hold a description that is still a contract, and `smallest` is the
  // measurement that says so: the narrowest level of THIS body that passed the contract
  // predicate. It is measured over every level walked, before the budget test, so the
  // figure is the size the operator must raise the knob to even when the budget sat below
  // it — which is exactly the case the operator reads. A body that offered no such level
  // at all (no block to shed, no criteria section to keep) has no contract to name, and
  // the refusal says so rather than quoting a size it never assembled.
  if (smallest === undefined) {
    trace(
      `plan-body-budget: no description of ${String(utf8Bytes(body))} bytes carries a block and a criteria section within ${String(maxBytes)} — the filing is refused rather than filed over budget`,
    );
    return { minimumBytes: utf8Bytes(body), budgetBytes: maxBytes, criteriaMoved: 0 };
  }
  trace(
    `plan-body-budget: no criterion-carrying description fits ${String(maxBytes)} bytes (the smallest one for this body is ${String(smallest)}) — the filing is refused rather than filed over budget`,
  );
  return { minimumBytes: smallest, budgetBytes: maxBytes, criteriaMoved: 0 };
}

/**
 * The description a refused create is retried with — or the reason it will not fit.
 *
 * The one call a refused create is retried with, asked under the budget the FIRST send
 * was held to: the budget is a parameter rather than a knob read here, because a retry
 * that re-read `PI_ENSEMBLE_PLAN_BODY_BYTES` measures its candidate against a number
 * the transport never applied to the bytes it is replacing — and the description it
 * hands back is the one the caller then sends.
 *
 * The shed walks the levels from the WIDEST and stops at the first whose assembled
 * description still carries a fitting `pi-spec v1` block WITH at least one criterion,
 * within that budget. A description whose block reads `"criteria":[]` is a pointer line
 * and an empty contract, so where NO level can carry a criterion inside the budget the
 * answer is a refusal naming the bytes the first send measured and the budget in force:
 * the caller files nothing rather than sending the bytes the transport already refused.
 *
 * The pre-shed guard is the exception, and deliberate: when the DRAFTED body itself
 * carries no block or no criteria section there is nothing to compact toward, so the
 * retry re-sends the ORIGINAL description beside the same overflow comment — a drafted
 * block with zero criteria is operator/deriver authority, not something this shed may
 * narrow away.
 *
 * When the first send was ALREADY a compact + overflow pair, the caller re-sends that
 * pair — one level of compaction is all the criteria offer, and a second would be a
 * guess that costs a duplicate issue.
 */
export function compactBodies(body: string, marker: string, maxBytes: number): CompactBodies {
  // The same shed `planFiledBodies` runs, but stopped at the first level that still
  // answers a CONTRACT rather than taken to its bottom: the scope section goes first
  // (the one part AC11 does not require in the body), then the block's criteria and the
  // kept criteria together, one at a time. `fitBlock` is what decides the block is
  // still a block — a rebuilt block that no longer round-trips is not a fitting one.
  if (specBlockOf(body, fitBlockNow) === "" || criteriaOf(body).length === 0) {
    // Nothing to compact toward: the shed's floor would be a pointer line, and the
    // transport refused the ORIGINAL bytes, so a pointer is both a lost contract and
    // no answer to the refusal. The retry is the same pair, and the report says so.
    // The comment is still the neutralised copy — every overflow travels neutralised.
    return { body, overflow: overflowSpecText(body), criteriaMoved: 0 };
  }
  const wrap = provenanceWrapper(body);
  const scope = sectionOf(wrap.inner, "## Context & motivation");
  const draftedHadBlock = specBlockOf(wrap.inner, (b) => b) !== "";
  const priorCeiling = compactBlockCriteriaMax;
  try {
    for (const level of shedLevels(
      wrap.inner,
      marker,
      wrap,
      scope,
      levelParts,
      lowerBlockCeiling,
    )) {
      // The level is returned, not discarded: this is the widest description that
      // still fits AND still carries a criterion, which is why the retry keeps the
      // most contract it can. An emptied block never fits, however well it measures.
      if (
        levelIsContract(level.description, draftedHadBlock) &&
        utf8Bytes(level.description) <= maxBytes
      ) {
        return {
          body: level.description,
          overflow: overflowSpecText(body),
          criteriaMoved: level.criteriaMoved,
        };
      }
    }
  } finally {
    compactBlockCriteriaMax = priorCeiling;
  }
  // Every level that carries a criterion is bigger than the budget, and the levels
  // below it are not contracts. Re-sending the refused bytes would be a create that
  // changes nothing and may file a duplicate, so the answer is the refusal and the two
  // numbers the operator needs: what was sent, and what it was held to.
  trace(
    `plan-body-budget: no criterion-carrying compact description of ${String(utf8Bytes(body))} bytes fits ${String(maxBytes)} — the retry is refused rather than re-sent`,
  );
  return { minimumBytes: utf8Bytes(body), budgetBytes: maxBytes, criteriaMoved: 0 };
}
