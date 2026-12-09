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
import { sectionLines } from "./plan-pi-spec-descriptor.ts";
import { PI_SPEC_HEADING, PI_SPEC_READINESS_PREFIX } from "./plan-pi-spec.ts";
import { PROVENANCE_MARKER_PREFIX } from "./plan-provenance.ts";
import { AC_FALLBACK } from "./plan-validate.ts";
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
function bulletText(line: string): string {
  return line.replace(/^[-*]\s+/, "").trim();
}

/**
 * The `## Acceptance criteria` bullets, in order, as the drafter wrote them.
 *
 * The read is the drafter's own fence-aware walk over the same heading
 * ({@link sectionLines}), so the criteria the compact body keeps are exactly the
 * criteria the machine block was derived from — a description that kept a bullet
 * the block refused would put two contracts on one ticket. The status/placeholder
 * filter is the drafter's: an italic line, the `AC_FALLBACK` notice or a `...`
 * stub is not a criterion and never counts toward the cap.
 */
function criteriaOf(body: string): string[] {
  return sectionLines(body, "Acceptance criteria")
    .map(([l]) => l.trim())
    .filter((l) => /^(?:[-*]|\d+[.)])\s+/.test(l))
    .map(bulletText)
    .filter(
      (l) => l !== "" && !l.startsWith("_") && !l.startsWith(AC_FALLBACK) && !l.startsWith("..."),
    );
}

/** The bullet lines of the criteria section, in order, with their markers intact. */
function criteriaBullets(body: string): string[] {
  return sectionLines(body, "Acceptance criteria")
    .map(([l]) => l)
    .filter((l) => /^(?:[-*]|\d+[.)])\s+/.test(l.trim()))
    .filter((l) => {
      const t = bulletText(l.trim());
      return t !== "" && !t.startsWith("_") && !t.startsWith(AC_FALLBACK) && !t.startsWith("...");
    });
}

/** Every `## ` section of the body, in order, heading included. */
function sections(body: string): string[] {
  const out: string[] = [];
  let current: string[] | undefined;
  for (const line of body.split("\n")) {
    if (/^##\s/.test(line)) {
      if (current) out.push(current.join("\n").trimEnd());
      current = [line];
    } else if (current) current.push(line);
  }
  if (current) out.push(current.join("\n").trimEnd());
  return out;
}

/**
 * The ```pi-spec v1``` section: the heading, its fenced run, and the operator-visible
 * readiness line under it.
 *
 * The readiness line travels with the fence because it is the part of the block a
 * HUMAN reads — the fence is what a machine parses, and `size L … split it` is what
 * tells the operator the plan is too big for one run. A compaction that kept the
 * fence and dropped the note would file a block that reads as ready when the plan
 * is not.
 */
function specBlockOf(body: string): string {
  const block = sections(body).find((s) => s.split("\n")[0]?.trim() === PI_SPEC_HEADING);
  if (block === undefined) return "";
  // The block is the heading and ONE fenced run: everything below the closing
  // fence belongs to another section and does not belong in the description —
  // except the readiness line, which belongs to the block and is kept with it.
  const lines = block.split("\n");
  let opens = -1;
  for (let i = 1; i < lines.length; i++) {
    if (/^```/.test((lines[i] as string).trim())) {
      opens = i;
      break;
    }
  }
  if (opens < 0) return "";
  let closes = -1;
  for (let i = opens + 1; i < lines.length; i++) {
    if ((lines[i] as string).trim() === "```") {
      closes = i;
      break;
    }
  }
  if (closes < 0) return "";
  // A fenced run with nothing inside it is not a contract: filing an empty block
  // would read as a spec the machine can parse and the drafter never wrote.
  const fenced = lines
    .slice(opens + 1, closes)
    .join("\n")
    .trim();
  if (fenced === "") return "";
  const readiness = lines
    .slice(closes + 1)
    .find((l) => (l as string).trim().startsWith(PI_SPEC_READINESS_PREFIX));
  const tail = readiness === undefined ? "" : `\n${readiness.trim()}`;
  // The cap is applied HERE rather than where the parts are joined: the block is
  // read as one string by every caller, so a block trimmed downstream would leave
  // this function answering something other than what the description carries.
  return fitBlock(
    `${lines
      .slice(0, closes + 1)
      .join("\n")
      .trimEnd()}${tail}`,
  );
}

/** The heading line of a section, and every line under it. */
function sectionOf(body: string, heading: string): string {
  return sections(body).find((s) => s.split("\n")[0]?.trim() === heading) ?? "";
}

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
 * The lines the provenance wrapper put around the drafted body, if it put any.
 *
 * They are appended AFTER the render-budget fitter (`withProvenance`), so the
 * fitter cannot trim them and the filing may not either: an italic line naming who
 * commissioned the ticket and a trailing `<!-- pi-rukas:provenance v1 … -->` are
 * what make a filed issue attributable, and a compaction that dropped them would
 * silently strip attribution from exactly the large specs that get compacted. The
 * wrapper is recognised by its marker alone — the marker comment is the proof that
 * this body carries a pi-rukas wrapper, and a first line that merely happens to be
 * italic (a drafter's emphasis) is never stripped as one. When the marker is present
 * the italic line is dropped with it: `withProvenance` writes the pair, so a body
 * that carries one carries the other.
 *
 * Anything AFTER the marker is a disclosure, not part of the wrapper — the driver
 * appends the render-budget compaction note and the NEVER-CLAIM block after
 * `withProvenance` closed the pair (plan-driver.ts). `note` keeps those bytes, `last`
 * keeps only the marker line, and `wrapAround` puts each back in the position the
 * drafter gave it: the marker closes the description and the disclosures follow it.
 * The headroom the budget counts for `note` is what keeps the assembled description
 * inside the budget with the disclosures still on it.
 */
function provenanceWrapper(body: string): {
  first: string;
  last: string;
  inner: string;
  note: string;
} {
  const lines = body.split("\n");
  const first = lines[0]?.trim() ?? "";
  const markerAt = lines.findIndex((l) => l.trim().startsWith(PROVENANCE_MARKER_PREFIX));
  const hasMarker = markerAt >= 0;
  if (!hasMarker) return { first: "", last: "", inner: body, note: "" };
  const hasLine = /^_.*_$/.test(first) && first.length > 2 && markerAt > 0;
  // Anything the drafter appended AFTER its marker (the compaction note, the
  // NEVER-CLAIM disclosure) is a disclosure, not part of the tail line: the
  // driver writes those after `withProvenance` closed the pair. It comes off
  // here and goes back with the tail, BELOW the marker, where the drafter put
  // it — so the compaction cannot drop a disclosure and cannot move one.
  const tail = lines
    .slice(markerAt + 1)
    .join("\n")
    .trim();
  return {
    first: hasLine ? first : "",
    last: lines[markerAt]?.trim() ?? "",
    inner: lines
      .slice(hasLine ? 1 : 0, markerAt)
      .join("\n")
      .trim(),
    note: tail,
  };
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
    specBlockOf(body),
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
          return { body: assembled, overflow: body, criteriaMoved };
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
