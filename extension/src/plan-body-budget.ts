import { sectionLines } from "./plan-pi-spec-descriptor.ts";
import { PI_SPEC_HEADING, PI_SPEC_READINESS_PREFIX } from "./plan-pi-spec.ts";
import { PROVENANCE_MARKER_PREFIX } from "./plan-provenance.ts";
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
 * The same text shrunk until it fits `maxBytes`, cut on a whole code point.
 *
 * The compact description must fit a BYTE budget, and the criteria section is
 * never dropped, so when it alone would overflow the budget its bullets are the
 * only thing left to shrink. The cut is a prefix of the original bullet — never a
 * rewording — and the text names what it dropped, so a reader sees a shortened
 * criterion rather than mistaking a fragment for the whole promise.
 */
function fitText(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text;
  const note = (dropped: number): string => ` […${String(dropped)} characters kept in the comment]`;
  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (utf8Bytes(`${chars.slice(0, mid).join("")}${note(chars.length - mid)}`) <= maxBytes) {
      low = mid;
    } else high = mid - 1;
  }
  return low === 0
    ? note(chars.length)
    : `${chars.slice(0, low).join("")}${note(chars.length - low)}`;
}

/**
 * A body's acceptance-criteria section read fence-aware, as `[line, inUnclosedSample]`.
 *
 * The drafter's own reader ({@link criteriaBullets}) and this one are the same walk
 * over the same heading, so the criteria the compact body keeps are exactly the
 * criteria the machine block was derived from — a description that kept a bullet the
 * block refused would put two contracts on one ticket.
 */
function acSection(body: string): [string, boolean][] {
  return sectionLines(body, "Acceptance criteria");
}

/** The section's bullets, in order, with the drafter's status/placeholder filter. */
function acBullets(body: string): string[] {
  return acSection(body)
    .map(([l]) => l.trim())
    .filter((l) => /^[-*]\s+/.test(l))
    .map(bulletText)
    .filter(
      (l) => l !== "" && !l.startsWith("_") && !l.startsWith(AC_FALLBACK) && !l.startsWith("..."),
    );
}

/**
 * The `## Acceptance criteria` bullets, in order.
 *
 * The fence-aware read is primary; the plain scan is the fallback for the one shape
 * it cannot answer — a body whose LAST code fence was never closed, where the walk
 * reads the tail as sample text and yields nothing. On such a body the fallback
 * keeps the criteria that are plainly there rather than filing a compact description
 * whose contract lives only in the comment.
 */
function criteriaOf(body: string): string[] {
  const fenced = acBullets(body);
  if (fenced.length > 0) return fenced;
  const lines = body.split("\n");
  const at = lines.findIndex((l) => l.trim() === "## Acceptance criteria");
  if (at < 0) return [];
  const out: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (/^##\s/.test(line)) break;
    if (/^[-*]\s+/.test(line)) out.push(bulletText(line));
  }
  return out;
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
  let closes = -1;
  for (let i = 2; i < lines.length; i++) {
    if ((lines[i] as string).trim() === "```") {
      closes = i;
      break;
    }
  }
  if (closes < 0) return "";
  const readiness = lines
    .slice(closes + 1)
    .find((l) => (l as string).trim().startsWith(PI_SPEC_READINESS_PREFIX));
  const tail = readiness === undefined ? "" : `\n${readiness.trim()}`;
  return `${lines
    .slice(0, closes + 1)
    .join("\n")
    .trimEnd()}${tail}`;
}

/** The heading line of a section, and every line under it. */
function sectionOf(body: string, heading: string): string {
  return sections(body).find((s) => s.split("\n")[0]?.trim() === heading) ?? "";
}

/**
 * The compact body's acceptance-criteria section.
 *
 * The kept bullets are the section's own lines — the drafter's markdown survives
 * compaction (a `*` bullet stays a `*` bullet) — and the status/placeholder filter
 * decides which of them are criteria, so the section a reader sees is a PREFIX of
 * the section the operator reviewed. `kept` is the same slice of the same filter
 * this function applies, so the count the pointer line reports is the count the
 * section dropped. When the body carries no criteria at all there is no section to
 * keep: an empty one would be a heading that promises a contract nobody wrote.
 */
function criteriaSection(body: string, kept: number, moved: number, maxBytes: number): string {
  const bullets = acSection(body)
    .map(([l]) => l)
    .filter((l) => /^[-*]\s+/.test(l.trim()))
    .filter((l) => {
      const t = bulletText(l.trim());
      return t !== "" && !t.startsWith("_") && !t.startsWith(AC_FALLBACK) && !t.startsWith("...");
    })
    .slice(0, kept);
  if (bullets.length === 0) return "";
  const note =
    moved > 0
      ? `\n\n_${String(moved)} further acceptance criteria are in the issue's first comment._`
      : "";
  // Each bullet gets its fair share of what is left after the heading, the note
  // and the join between bullets; the budget is the caller's, so a criteria section
  // can never be the part that blows the description past it.
  const per = Math.max(
    32,
    Math.floor(
      (maxBytes - utf8Bytes(`## Acceptance criteria\n\n${note}`)) / Math.max(1, bullets.length),
    ) - 2,
  );
  const keptLines = bullets.map((l) => fitText(l.trim(), per));
  const section = `## Acceptance criteria\n\n${keptLines.join("\n")}${note}`;
  // A budget too small for the heading and the note is a budget that carries no
  // criteria: filing the pointer alone is honest, filing a heading with nothing
  // under it is a contract that promises nothing.
  return utf8Bytes(section) <= maxBytes ? section : "";
}

/**
 * The pointer line the compact body ends with.
 *
 * Written by THIS module after every other part is chosen, so nothing downstream
 * can trim it, and it is the only thing telling a reader of the description alone
 * that the full text is a comment carrying a fixed marker.
 */
function pointerLine(criteriaMoved: number, marker: string): string {
  return (
    `_[pi-rukas: the full spec is the issue's first comment, marked \`${marker}\`; ` +
    `${String(criteriaMoved)} acceptance criteria and the remaining sections are there.]_`
  );
}

/**
 * The shortest description this seam will file: the pointer line whole, plus one
 * character of slack for the join between parts.
 *
 * The pointer is the smallest a compact body can be and still tell a reader the
 * full text is a comment, so it is the floor the criteria section budgets
 * against. Anything smaller would file a description that hides the overflow.
 */
function pointerFloor(marker: string): number {
  return utf8Bytes(pointerLine(0, marker)) + 2;
}

/**
 * The two lines the provenance wrapper put around the drafted body, if it put any.
 *
 * They are appended AFTER the render-budget fitter (`withProvenance`), so the
 * fitter cannot trim them and the filing may not either: an italic line naming who
 * commissioned the ticket and a trailing `<!-- pi-rukas:provenance v1 … -->` are
 * what make a filed issue attributable, and a compaction that dropped them would
 * silently strip attribution from exactly the large specs that get compacted. The
 * wrapper is recognised by its own shape rather than by being handed the input —
 * this seam is called with the body the driver assembled, and it must not need to
 * know who called it.
 */
function provenanceWrapper(body: string): { first: string; last: string; inner: string } {
  const lines = body.split("\n");
  const first = lines[0]?.trim() ?? "";
  const last = lines[lines.length - 1]?.trim() ?? "";
  const hasLine = /^_.*_$/.test(first) && first.length > 2;
  const hasMarker = last.startsWith(PROVENANCE_MARKER_PREFIX) && last.endsWith("-->");
  if (!hasLine && !hasMarker) return { first: "", last: "", inner: body };
  return {
    first: hasLine ? first : "",
    last: hasMarker ? last : "",
    inner: lines
      .slice(hasLine ? 1 : 0, lines.length - (hasMarker ? 1 : 0))
      .join("\n")
      .trim(),
  };
}

/**
 * The driver's compaction disclosure line, if the drafted body carries one.
 *
 * The fitter appends `> Compacted to fit …` to the body and the provenance wrapper
 * closes the body after it, so recognising the line by its own shape is what keeps
 * it inside the description: a filing that cut it would hand the operator a
 * cut-down body that no longer says it was cut down.
 */
function compactionDisclosure(body: string): string {
  const line = body
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("> Compacted to fit"));
  return line ?? "";
}

/**
 * The parts a compact description carries, in the order they appear.
 *
 * The driver's own compaction disclosure (the `> Compacted to fit …` note the
 * renderer appends to the drafted body) is carried through as a part of its own:
 * it is a sentence about the body, so it belongs INSIDE the provenance wrapper, and
 * a compaction that dropped it would file a cut-down description that no longer says
 * it was cut down.
 */
function compactParts(body: string, marker: string, maxBytes: number): string[] {
  const all = criteriaOf(body);
  const kept = Math.min(all.length, COMPACT_CRITERIA_MAX);
  const moved = all.length - kept;
  const disclosure = compactionDisclosure(body);
  // What the criteria section may use is the budget less the other parts and the
  // blank lines between them — the reserve is measured, not guessed, so the
  // assembled description cannot overshoot because the section was generous. It
  // never goes below the pointer's own width, so the section is always given
  // something to fit into and the pointer is always afforded.
  const others = [specBlockOf(body), sectionOf(body, "## Context & motivation"), disclosure].filter(
    (p) => p.trim() !== "",
  );
  const pointer = pointerLine(moved, marker);
  const reserve = others.reduce((n, p) => n + utf8Bytes(p) + 2, 0) + utf8Bytes(pointer) + 2;
  return [
    ...others,
    criteriaSection(body, kept, moved, Math.max(pointerFloor(marker), maxBytes - reserve)),
    pointer,
  ].filter((p) => p.trim() !== "");
}

/** What one filing sends: the description, and the full text for its first comment. */
export interface FiledBodies {
  /** The description the create call carries. */
  body: string;
  /** The full spec, when the whole text did not fit and travels as the first comment. */
  overflow?: string;
  /** How many acceptance criteria moved from the body to the comment. */
  criteriaMoved: number;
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
 * criteria and the pointer line; when even that does not fit, the parts a reader
 * can do without (the block, then the scope) are dropped and the criteria plus the
 * pointer remain — a description that cannot carry the pointer would file a ticket
 * whose contract lives only in a comment nobody told the reader about. Any
 * provenance wrapper the drafted body carried is put back WHOLE around the result
 * (`provenanceWrapper`): those two lines are the body's attribution, and they are
 * the one part of a filing no compaction may touch.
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
  const parts = compactParts(wrap.inner, marker, Math.max(0, maxBytes - wrapperBytes(wrap)));
  // The droppable parts, in the order a reader can best afford to lose them. The
  // criteria section and the pointer line are never candidates: the first is the
  // contract the description exists to carry, the second is how anyone finds the
  // rest.
  const scope = sectionOf(wrap.inner, "## Context & motivation");
  const block = specBlockOf(wrap.inner);
  const chosen = [...parts];
  for (const droppable of [block, scope]) {
    if (utf8Bytes(chosen.join("\n\n")) + wrapperBytes(wrap) <= maxBytes) break;
    const at = chosen.indexOf(droppable);
    if (at >= 0) chosen.splice(at, 1);
  }
  return {
    body: wrapAround(wrap, chosen.join("\n\n")),
    overflow: body,
    criteriaMoved: criteriaOf(wrap.inner).slice(COMPACT_CRITERIA_MAX).length,
  };
}

/** The bytes the wrapper adds around the compact description (its two joins included). */
function wrapperBytes(wrap: { first: string; last: string }): number {
  return (
    (wrap.first === "" ? 0 : utf8Bytes(wrap.first) + 2) +
    (wrap.last === "" ? 0 : utf8Bytes(wrap.last) + 2)
  );
}

/** Put the provenance lines back where the drafted body had them: first, and last. */
function wrapAround(wrap: { first: string; last: string }, inner: string): string {
  const head = wrap.first === "" ? "" : `${wrap.first}\n\n`;
  const tail = wrap.last === "" ? "" : `\n\n${wrap.last}`;
  return `${head}${inner}${tail}`;
}
