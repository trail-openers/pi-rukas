import { SPEC_INFO, fencedBlocks, outsideFences } from "./lean/spec.ts";
import { DRIVER_NOTE_PREFIXES } from "./plan-dropped-artifact.ts";
import { sectionLines } from "./plan-pi-spec-descriptor.ts";
/**
 * plan-body-readers — the reads `plan-body-budget.ts` assembles a compact
 * description from, kept apart from the budget that decides what fits.
 *
 * These are the body's STRUCTURE readers: which lines are the drafter's criteria,
 * where the `## ` sections begin and end, where the `pi-spec v1` fence runs, and
 * which lines are the provenance wrapper rather than the drafted text. They carry no
 * notion of bytes: what the budget does with what they answer lives in
 * `plan-body-budget.ts`, and a reader here that trimmed something would put two
 * contracts on one ticket — a description that kept a bullet the block refused, or a
 * disclosure the compaction moved above its attribution line.
 *
 * `fitBlock` is passed IN rather than imported: the criteria ceiling a block is
 * fitted to is the byte budget's to lower, and a reader that read the budget module's
 * live value would make the two modules mutually dependent.
 */
import { PI_SPEC_HEADING, PI_SPEC_READINESS_PREFIX } from "./plan-pi-spec.ts";
import { PROVENANCE_MARKER_PREFIX } from "./plan-provenance.ts";
import { AC_FALLBACK } from "./plan-validate.ts";

/** The bullet's text, with the marker and surrounding whitespace stripped. */
export function bulletText(line: string): string {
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
export function criteriaOf(body: string): string[] {
  return sectionLines(body, "Acceptance criteria")
    .map(([l]) => l.trim())
    .filter((l) => /^(?:[-*]|\d+[.)])\s+/.test(l))
    .map(bulletText)
    .filter(
      (l) => l !== "" && !l.startsWith("_") && !l.startsWith(AC_FALLBACK) && !l.startsWith("..."),
    );
}

/** The bullet lines of the criteria section, in order, with their markers intact. */
export function criteriaBullets(body: string): string[] {
  return sectionLines(body, "Acceptance criteria")
    .map(([l]) => l)
    .filter((l) => /^(?:[-*]|\d+[.)])\s+/.test(l.trim()))
    .filter((l) => {
      const t = bulletText(l.trim());
      return t !== "" && !t.startsWith("_") && !t.startsWith(AC_FALLBACK) && !t.startsWith("...");
    });
}

/**
 * Every `## ` section of the body, in order, heading included. A `## ` line inside a
 * fenced block (a quoted plan, a sample) is content of the section it stands in.
 */
export function sections(body: string): string[] {
  const out: string[] = [];
  let current: string[] | undefined;
  const lines = body.split("\n");
  const outside = outsideFences(lines);
  for (const [i, line] of lines.entries()) {
    if (outside[i] && /^##\s/.test(line)) {
      if (current) out.push(current.join("\n").trimEnd());
      current = [line];
    } else if (current) current.push(line);
  }
  if (current) out.push(current.join("\n").trimEnd());
  return out;
}

/** The heading line of a section, and every line under it. */
export function sectionOf(body: string, heading: string): string {
  return sections(body).find((s) => s.split("\n")[0]?.trim() === heading) ?? "";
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
 *
 * The block's criteria ceiling is applied by `fitBlock`, which the caller supplies:
 * the ceiling belongs to the byte budget, and the read belongs here.
 */
export function specBlockOf(body: string, fitBlock: (block: string) => string): string {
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
  // The note is the first line with text below the fence, as the section renders it:
  // a later line is another part's text (the person's original request, folded right
  // after the contract, may hold a line that reads like one) and is never the note.
  const below = lines.slice(closes + 1).find((l) => (l as string).trim() !== "");
  const readiness = below?.trim().startsWith(PI_SPEC_READINESS_PREFIX) ? below : undefined;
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

/**
 * The criteria texts a description's `pi-spec v1` block carries, in order.
 *
 * `undefined` when the description carries no readable object block: the shed's floor
 * asks whether the block still holds a criterion WITH WORDS, and a block that cannot be
 * read is not a description that carries one. Kept here rather than in the budget
 * module because it is a read of the fence — the bytes the budget measures are what
 * this read returned.
 */
export function blockCriteriaTexts(description: string): string[] | undefined {
  // `fencedBlocks` returns only the outermost blocks: a `pi-spec v1` fence quoted
  // inside a longer fence is content of that fence, never the description's block.
  const block = fencedBlocks(description).find((b) => b.info === SPEC_INFO);
  if (block === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(block.content);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const criteria = (parsed as { criteria?: unknown }).criteria;
  if (!Array.isArray(criteria)) return undefined;
  return criteria.map((c) =>
    typeof c === "object" && c !== null ? String((c as { text?: unknown }).text ?? "") : "",
  );
}

/**
 * The index of the wrapper's provenance marker line in `lines` (a body split on
 * "\n"), or -1. The marker is the LAST one outside every fence: a re-planned body
 * that quotes its earlier plan carries that plan's marker inside the quote, and the
 * quote is content. Every reader of a filed body's marker goes through here.
 */
export function provenanceMarkerAt(lines: readonly string[]): number {
  const outside = outsideFences(lines);
  let markerAt = -1;
  for (const [i, l] of lines.entries()) {
    if (outside[i] && l.trim().startsWith(PROVENANCE_MARKER_PREFIX)) markerAt = i;
  }
  return markerAt;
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
 * keeps only the marker line, and `wrapAround` (in `plan-body-shed.ts`) puts each back
 * in the position the
 * drafter gave it: the marker closes the description and the disclosures follow it.
 * The headroom the budget counts for `note` is what keeps the assembled description
 * inside the budget with the disclosures still on it.
 */
export function provenanceWrapper(body: string): {
  first: string;
  last: string;
  inner: string;
  note: string;
} {
  const lines = body.split("\n");
  const first = lines[0]?.trim() ?? "";
  const markerAt = provenanceMarkerAt(lines);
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
 * `text` without the paragraphs, outside fences, that begin with one of `prefixes`, and
 * those paragraphs. A paragraph that begins with `>` runs on over the `>` lines below it.
 */
export function takeParagraphs(
  text: string,
  prefixes: readonly string[],
): { text: string; taken: string[] } {
  const lines = text.split("\n");
  const outside = outsideFences(lines);
  const kept: string[] = [];
  const taken: string[] = [];
  let quoted = false;
  for (const [i, line] of lines.entries()) {
    if (outside[i] && prefixes.some((p) => line.startsWith(p))) {
      taken.push(line);
      quoted = line.startsWith(">");
    } else if (quoted && line.startsWith(">")) taken[taken.length - 1] += `\n${line}`;
    else {
      quoted = false;
      kept.push(line);
    }
  }
  return { text: kept.join("\n"), taken };
}

/**
 * The wrapper a compaction puts back around the description it rebuilds. A body laid
 * out in a caller's template (plan-template.ts) holds the driver's notes (the compaction
 * note, the NEVER CLAIM block) in its `rest` slot, ABOVE the marker, so the wrapper's
 * `note` is empty and the rebuilt description would lose them. Here they come out of
 * `inner` and become the `note`, so the compact description carries them below the
 * marker as it does a default body's. A body with a note after its marker is unchanged.
 */
export function compactionWrapper(body: string): ReturnType<typeof provenanceWrapper> {
  const wrap = provenanceWrapper(body);
  if (wrap.last === "" || wrap.note !== "") return wrap;
  const notes = takeParagraphs(wrap.inner, DRIVER_NOTE_PREFIXES);
  if (notes.taken.length === 0) return wrap;
  return { ...wrap, inner: notes.text.trim(), note: notes.taken.join("\n\n") };
}
