/**
 * plan-template — a caller's layout for the planned body (`plan --template <file>`).
 *
 * The pipeline drafts, checks and fits the body in today's default shape, and the
 * template is filled LAST, from the parts that shape already holds: nothing upstream
 * reads the caller's layout, so the readers that derive the contract from the drafted
 * sections stay on the canonical body. The read-back that guards the `pi-spec v1`
 * block runs again on the FINAL body, provenance included.
 *
 * SLOT SYNTAX. A slot is `{{name}}` alone on a line, at the start of the line, with
 * nothing after it but spaces, and a blank line (or the template's start or end) on each
 * side, so no template text glues onto what the slot holds. The slots and what fills
 * them:
 *
 *   - `summary`        `## Summary` with the contract's `problem` alone (a drafted
 *                      `## Summary` or `## Context & motivation` is dropped); without
 *                      a contract, the first of those two sections
 *   - `size`           `Size: small|medium|large`, the contract's `size` in words
 *   - `done_when`      the `## Acceptance criteria` section, its bullets the contract's
 *                      criteria, one each with the same text, neutralised as the
 *                      summary is (status notes kept, and a count of the drafted
 *                      criteria the block does not hold)
 *   - `where`          the `## References` section
 *   - `out_of_scope`   the `## Out of scope` section
 *   - `open_questions` the `## Open Questions` section
 *   - `contract`       the `## Spec (pi-spec v1)` section; REQUIRED
 *   - `original`       the person's request kept verbatim (`plan --original`,
 *                      plan-original.ts): its `pi-original v1` block, bare
 *   - `rest`           every other section the planner writes, in its own order
 *                      (images, dropped items, exclusions, sub-issues, a spike's
 *                      deliverable, disclosures), any named section whose slot the
 *                      template leaves out, then the driver's `> ` notes (the
 *                      compaction note, the NEVER CLAIM block); REQUIRED, so
 *                      nothing vanishes
 *
 * With a contract the prose is rendered from it, wherever its section lands, so the
 * folded contract and what a person reads never differ; the drafted sections it
 * replaces are not filed beside it; the contract's `problem` and each criterion go in as
 * plain text, their markup neutralised. A heading drafted twice is written once (the repeat's lines under
 * the first, a part already there dropped), and a heading with nothing under it is left
 * out. Every CR is LF, and the hidden characters stripped, before the prose is read;
 * then every drafted fence labelled `pi-spec` or `pi-original`, at any depth, takes its
 * `-example` form, and the filled body must hold exactly the planner's live blocks
 * (`finalBodyInvariant`, plan-template-final.ts) or the plan is refused.
 * In every drafted section each `<` outside fenced code, code spans included, is written
 * `&lt;` (`escapeProse`), so no HTML block, comment, fold or tag forms from the prose and
 * none hides a fence. Before any part is placed, each prose slot is checked for a fence
 * left open, one a list may end elsewhere, or one opened inside a list item or a quote
 * (`proseFences`): such a plan is refused (`PlanProseRefused`) and nothing is filed.
 *
 * A slot whose part is empty is left out with its line, and a `<details>` fold whose
 * slots are all empty is left out whole. The provenance is wrapped around the filled
 * body with the marker as its LAST line; the template places none. The fitter holds the
 * template's whole text back from the body budget (`templateReservation`).
 *
 * THE TEMPLATE IS UNTRUSTED, AND AN ALLOW-LIST. Markdown and HTML have too many ways to
 * open a block that swallows what follows (comments, `<?`, `<pre>`, fences, quotes that
 * glue onto a note), so no construct is refused by name: after CRLF becomes LF, every
 * line must be one of
 *
 *   - a slot line, as above;
 *   - a fold line, whole, with no leading whitespace, in lower case: `<details>` or
 *     `<details data-pi="…" data-id="…">` (each attribute at most once, its value of
 *     `[a-z0-9-]`), `<summary>text</summary>` (text without `<`, inside a fold) or
 *     `</details>`; balanced and nested;
 *   - a blank line;
 *   - plain text: no `<` anywhere, no `{{slot}}`, and not starting, after up to three
 *     spaces, a quote, heading, fence, list, table, setext underline or (at four)
 *     indented code (`BLOCK_START`).
 *
 * A lone CR (a line break to markdown, not to this check), a BOM, and any control or
 * format character (tab, bidi, zero-width) are refused anywhere, and so is a run of 3+
 * backticks or tildes anywhere on any line (`FENCE_RUN`: a footnote definition's
 * `[^1]: ```pi\-spec v1` opens a fence on GitHub; a layout needs none). So is a template that
 * lacks the `contract` or the `rest` slot, names an unknown slot or repeats one, puts a
 * prose slot above a machine slot (`contract`, `original`), or has a line that starts as
 * a driver note (`DRIVER_NOTE_PREFIXES`), which a compaction would carry as the
 * driver's. The machine parts stand above all prose; they may be folded.
 *
 * The template's SHA-256 is taken over its UTF-8 text with each CRLF as LF; a lone CR is
 * refused, so every line break it hashes is LF. It enters the reviewed digest, so a
 * dry run reviewed in one layout never files in another.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PiSpec } from "./lean/spec.ts";
import { type PlanBodyLayout, disclosedWithoutBlock, joinSections } from "./plan-body-layout.ts";
import { takeParagraphs } from "./plan-body-readers.ts";
import { DRIVER_NOTE_PREFIXES } from "./plan-dropped-artifact.ts";
import { renderOriginalBlock } from "./plan-original.ts";
import { criteriaBullets } from "./plan-pi-spec-descriptor.ts";
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_MAX_CRITERIA,
  PI_SPEC_OMISSION_PREFIX,
  PI_SPEC_PROBLEM_MAX_CHARS,
  placePiSpecSection,
  renderPiSpecSection,
} from "./plan-pi-spec.ts";
import { type PlanProvenance, renderProvenance } from "./plan-provenance.ts";
import { finalBodyInvariant, renameDraftedPiFences } from "./plan-template-final.ts";
import { escapeProse, plainLine, proseFences, stripHidden } from "./plan-template-plain.ts";

export const TEMPLATE_SLOTS = [
  "summary",
  "size",
  "done_when",
  "where",
  "out_of_scope",
  "open_questions",
  "contract",
  "original",
  "rest",
] as const;
export type TemplateSlot = (typeof TEMPLATE_SLOTS)[number];

/** The machine parts: they stand above every prose slot. */
const MACHINE_SLOTS: readonly TemplateSlot[] = ["contract", "original"];
const REQUIRED_SLOTS: readonly TemplateSlot[] = ["contract", "rest"];

/** The most a template may hold. */
export const PLAN_TEMPLATE_MAX_CHARS = 20_000;

/** A template that passed every check, with the hash the digest carries. */
export interface PlanTemplate {
  text: string;
  sha256: string;
}

/** A plan whose prose cannot be placed: the reason names the slot. Nothing is filed. */
export class PlanProseRefused extends Error {}
/** A filled body whose live blocks are not the planner's (`finalBodyInvariant`): the prose broke it. */
const refused = (why: string) => new PlanProseRefused(`the plan's prose is refused: ${why}`);

/** The drafted section a named slot takes, by its heading. */
const HEADING_SLOT: Record<string, TemplateSlot> = {
  "## Summary": "summary",
  "## Context & motivation": "summary",
  "## Acceptance criteria": "done_when",
  "## References": "where",
  "## Out of scope": "out_of_scope",
  "## Open Questions": "open_questions",
};

const SLOT_LINE = /^\{\{([A-Za-z0-9_-]*)\}\} *$/;
const ANY_SLOT = new RegExp(`\\{\\{(?:${TEMPLATE_SLOTS.join("|")})\\}\\}`);
const BLANK = /^ *$/;
/** A run of 3+ backticks or tildes anywhere on a template line: a fence (a footnote's too). */
const FENCE_RUN = /`{3,}|~{3,}/;
/** A CommonMark block a plain text line may not open: quote, heading, fence, list, table, setext, indented code. */
const BLOCK_START = /^(?: {0,3}(?:[>#=|+*-]|```|~~~|\d+[.)])| {4})/;
/** Control and format characters (Cc, Cf: tab, bidi, zero-width, BOM), and U+2060-U+206F whole. */
const HIDDEN_CHAR = /[\p{Cc}\p{Cf}\u2060-\u206F]/u;
/** The only fold lines allowed, whole, with no leading whitespace. */
const FOLD_OPEN = /^<details((?: data-(?:pi|id)="[a-z0-9-]+")*)>$/;
const FOLD_SUMMARY = /^<summary>[^<]*<\/summary>$/;
const FOLD_CLOSE = /^<\/details>$/;

const isSlot = (name: string): name is TemplateSlot =>
  (TEMPLATE_SLOTS as readonly string[]).includes(name);

/** A checked template's slots, by line index, and its `<details>` folds as [open, close] lines. */
interface TemplateShape {
  slots: Map<number, TemplateSlot>;
  folds: [number, number][];
}

/** A fold line of the strict set, by kind; undefined for any other line. */
function foldLine(line: string): "open" | "summary" | "close" | undefined {
  const bare = line.trimEnd();
  const attrs = FOLD_OPEN.exec(bare)?.[1];
  if (attrs !== undefined) {
    const names = [...attrs.matchAll(/data-(pi|id)=/g)].map((m) => m[1]);
    return new Set(names).size === names.length ? "open" : undefined;
  }
  if (FOLD_SUMMARY.test(bare)) return "summary";
  if (FOLD_CLOSE.test(bare)) return "close";
  return undefined;
}

/** The shape of a template, every line checked against the allow-list; an error naming the first fault. */
function templateShape(text: string): TemplateShape | { error: string } {
  if (text.startsWith("\uFEFF")) return { error: "it starts with a BOM (U+FEFF)" };
  if (text.includes("\r"))
    return { error: "it carries a lone CR, which markdown would read as a line break" };
  const lines = text.split("\n");
  const blank = (i: number) => i < 0 || i >= lines.length || BLANK.test(lines[i] ?? "");
  const slots = new Map<number, TemplateSlot>();
  const folds: [number, number][] = [];
  const open: number[] = [];
  for (const [i, line] of lines.entries()) {
    const n = i + 1;
    const hidden = HIDDEN_CHAR.exec(line)?.[0];
    if (hidden !== undefined) {
      const code = hidden.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0");
      return { error: `line ${n} carries U+${code}, a control or format character` };
    }
    if (DRIVER_NOTE_PREFIXES.some((p) => line.startsWith(p)))
      return { error: `line ${n} starts as a driver note, which a compaction would carry as one` };
    // A run that opens the line is named below as the markdown block it opens.
    if (FENCE_RUN.test(line) && !BLOCK_START.test(line))
      return {
        error: `line ${n} holds a run of three or more backticks or tildes, which can open a fence (a footnote's too); a layout needs no fence`,
      };
    const name = SLOT_LINE.exec(line)?.[1];
    if (name !== undefined) {
      if (!isSlot(name)) return { error: `line ${n} names an unknown slot {{${name}}}` };
      if ([...slots.values()].includes(name))
        return { error: `the slot {{${name}}} appears twice` };
      if (!blank(i - 1) || !blank(i + 1))
        return { error: `line ${n}: the slot {{${name}}} needs a blank line above and below` };
      slots.set(i, name);
      continue;
    }
    const fold = foldLine(line);
    if (fold === "open") open.push(i);
    else if (fold === "summary") {
      if (open.length === 0) return { error: `line ${n} puts a <summary> outside a <details>` };
    } else if (fold === "close") {
      const from = open.pop();
      if (from === undefined) return { error: `line ${n} closes a <details> never opened` };
      folds.push([from, i]);
    } else if (line.includes("<"))
      return {
        error: `line ${n} carries "<" but is not a whole <details> (only data-pi and data-id attributes), <summary>text</summary> or </details> line`,
      };
    else if (ANY_SLOT.test(line)) return { error: `line ${n}: a slot stands on a line of its own` };
    else if (!BLANK.test(line) && BLOCK_START.test(line))
      return {
        error: `line ${n} opens a markdown block (quote, heading, fence, list, table, setext underline or indented code); only plain text lines are allowed`,
      };
  }
  if (open[0] !== undefined) return { error: `the <details> on line ${open[0] + 1} never closes` };
  const named = [...slots.values()];
  const missing = REQUIRED_SLOTS.filter((s) => !named.includes(s));
  if (missing.length > 0)
    return { error: `it lacks the required ${missing.map((s) => `{{${s}}}`).join(" and ")} slot` };
  const lastMachine = Math.max(
    ...[...slots].filter(([, s]) => MACHINE_SLOTS.includes(s)).map(([i]) => i),
  );
  const prose = [...slots].find(([i, s]) => !MACHINE_SLOTS.includes(s) && i < lastMachine);
  if (prose) return { error: `the prose slot {{${prose[1]}}} stands above a machine slot` };
  return { slots, folds };
}

/** Check a template; the template with its hash, or why it is refused. */
export function parsePlanTemplate(raw: string): PlanTemplate | { error: string } {
  if (raw.length > PLAN_TEMPLATE_MAX_CHARS) {
    return { error: `the template is over ${PLAN_TEMPLATE_MAX_CHARS} characters` };
  }
  const text = raw.replaceAll("\r\n", "\n");
  const shape = templateShape(text);
  if ("error" in shape) return { error: `the template is refused: ${shape.error}` };
  return { text, sha256: createHash("sha256").update(text, "utf8").digest("hex") };
}

/** Read and check the template file a caller named. */
export async function readPlanTemplate(file: string): Promise<PlanTemplate | { error: string }> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (err) {
    return { error: `cannot read the template file: ${(err as Error).message}` };
  }
  return parsePlanTemplate(raw);
}

const SIZE_WORDS: Record<PiSpec["size"], string> = { S: "small", M: "medium", L: "large" };

/**
 * A drafted section as the contract says it: the criteria; any other as drafted. A status
 * note is a line outside fenced code that starts with `_`: a fenced line is code, which
 * placed outside its fence would be read as markup. Its `<` is `&lt;` (as `escapeProse`
 * left it, and once more where a repeat joined under the first copy read its fences
 * otherwise).
 */
function fromContract(heading: string, text: string, spec: PiSpec): string {
  if (heading !== "## Acceptance criteria") return text;
  const lines = text.split("\n");
  const { fenced } = proseFences(lines);
  const notes = lines
    .filter((l, i) => !fenced[i] && l.trim().startsWith("_"))
    .map((l) => l.replaceAll("<", "&lt;"));
  const more = criteriaBullets(text).length - spec.criteria.length;
  if (more > 0)
    notes.push(`_${more} more drafted criteria are not in the contract and not listed here._`);
  const bullets = spec.criteria.map((c) => `- ${plainLine(c.text)}`);
  return joinSections([heading, bullets.join("\n"), ...notes]);
}

/**
 * Sections by heading (trimmed; "" for the text above the first): a repeat's lines go
 * under the first copy, a part equal to one already there adds nothing, and a heading
 * with nothing under it is left out.
 */
function once(texts: readonly string[]): Map<string, string> {
  const unders = new Map<string, string[]>();
  for (const text of texts) {
    const [first = "", ...after] = text.split("\n");
    const heading = /^##\s/.test(first) ? first.trim() : "";
    const under = (heading === "" ? text : after.join("\n")).trim();
    const seen = unders.get(heading) ?? [];
    if (under !== "" && !seen.includes(under)) unders.set(heading, [...seen, under]);
  }
  return new Map([...unders].map(([h, u]) => [h, joinSections(h === "" ? u : [h, ...u])] as const));
}

/**
 * The body's chunks (any text above the first heading, then each `## ` section) given to
 * the slots, each escaped (`escapeProse`), a heading written once (`once`). With `spec` the
 * prose is rendered from it after the repeats are joined, so a repeated section's criteria are counted, and the
 * summary is the problem alone, first, the drafted sections that map to it dropped. A
 * slot takes the first section that maps to it; any other goes to `rest`.
 */
function slotParts(
  body: string,
  has: ReadonlySet<TemplateSlot>,
  spec: PiSpec | undefined,
): Record<TemplateSlot, string> {
  const parts = Object.fromEntries(TEMPLATE_SLOTS.map((s) => [s, ""])) as Record<
    TemplateSlot,
    string
  >;
  const chunks: string[][] = [[]];
  const lines = body.split("\n");
  const { fenced } = proseFences(lines);
  for (const [i, line] of lines.entries()) {
    if (!fenced[i] && /^##\s/.test(line)) chunks.push([]);
    chunks[chunks.length - 1]?.push(line);
  }
  const drafted = [...once(chunks.map((c) => escapeProse(c.join("\n").trim())))];
  const rendered: (readonly [string, string])[] = spec
    ? [
        ["## Summary", `## Summary\n\n${plainLine(spec.problem)}`],
        ...drafted
          .filter(([h]) => HEADING_SLOT[h] !== "summary")
          .map(([h, t]) => [h, fromContract(h, t, spec)] as const),
      ]
    : drafted;
  const rest: string[] = [];
  for (const [heading, text] of rendered) {
    const slot = HEADING_SLOT[heading];
    if (slot && has.has(slot) && parts[slot] === "") parts[slot] = text;
    else rest.push(text);
  }
  parts.rest = joinSections(rest);
  parts.size = spec ? `Size: ${SIZE_WORDS[spec.size]}` : "";
  return parts;
}

/**
 * Why a prose part cannot be placed: a fence it leaves open, one a list may end
 * elsewhere, or one opened inside a list item or a quote.
 */
function unbalanced(text: string): string | undefined {
  const { open, ambiguous, contained } = proseFences(text.split("\n"));
  if (open !== undefined) return `leaves the fence on its line ${open} open`;
  if (ambiguous !== undefined)
    return `has an indented fence on its line ${ambiguous} that holds a line indented less or an indented fence run, or whose closer is indented less, so a list may end or close it elsewhere`;
  if (contained !== undefined)
    return `has a fence on its line ${contained} that opens inside a list item or a quote, or is indented four spaces or more, which this reading does not follow`;
  return undefined;
}

/**
 * The template with each slot line replaced by its part. An empty part takes its line and
 * one blank line with it; a fold whose slots all came out empty goes whole, so no empty
 * `<details>` shell is filed.
 */
function fill(template: PlanTemplate, parts: Record<TemplateSlot, string>): string {
  const shape = templateShape(template.text);
  if ("error" in shape)
    throw new Error(`plan-template: a checked template no longer checks (${shape.error})`);
  const gone = new Set<number>();
  for (const [from, to] of shape.folds) {
    const inside = [...shape.slots].filter(([i]) => i > from && i < to);
    if (inside.length > 0 && inside.every(([, s]) => parts[s].trim() === ""))
      for (let i = from; i <= to; i++) gone.add(i);
  }
  const out: string[] = [];
  let dropBlank = false;
  for (const [i, line] of template.text.split("\n").entries()) {
    const slot = shape.slots.get(i);
    const part = gone.has(i) ? "" : slot === undefined ? undefined : parts[slot].trim();
    if (part === undefined) {
      if (!(dropBlank && line.trim() === "")) out.push(line);
      dropBlank = false;
      continue;
    }
    if (part !== "") out.push(part);
    dropBlank = part === "" && (out.length === 0 || out[out.length - 1]?.trim() === "");
  }
  return `${out.join("\n").trim()}\n`;
}

/**
 * The most the prose rendered from the contract adds over the drafted sections it
 * replaces: the problem with every character escaped (`&` → `&amp;`, five), each
 * criterion's escapes over the drafted bullet it replaces (four a character and a
 * line-start backslash), and 200.
 */
const CONTRACT_PROSE =
  5 * PI_SPEC_PROBLEM_MAX_CHARS +
  PI_SPEC_MAX_CRITERIA * (4 * PI_SPEC_CRITERION_MAX_CHARS + 1) +
  200;

/** The slot names a template uses. */
export function slotsOf(template: PlanTemplate): Set<TemplateSlot> {
  const shape = templateShape(template.text);
  return new Set("error" in shape ? [] : shape.slots.values());
}

/**
 * What the body fitter holds back for a template (plan-driver-phase3.ts): its whole text,
 * two line breaks a slot and the prose rendered from the contract (a summary as long as the
 * longest problem escaped, the size line, the count of criteria the block does not hold), more
 * than the filled template can add to the default body's width. 0 without a template.
 */
export function templateReservation(template: PlanTemplate | undefined): number {
  return template ? template.text.length + 2 * TEMPLATE_SLOTS.length + CONTRACT_PROSE : 0;
}

/** The filled body with the provenance around it: the italic line first, the marker LAST. */
function wrapped(filled: string, provenance: PlanProvenance | undefined): string {
  if (!provenance) return filled;
  const { firstLine, lastLine } = renderProvenance(provenance);
  return `${firstLine}\n\n${filled.trim()}\n\n${lastLine}`;
}

/**
 * The layout a caller's template makes. The contract is placed and read back as the
 * default layout does it; an omission line the placer wrote instead goes in the contract
 * slot. The driver's notes (the compaction note, the NEVER CLAIM block) go to `rest`,
 * after its sections. The template is then filled, the provenance wrapped around the whole
 * with the marker as its last line (a `> ` line in the template or the prose cannot move
 * it). Every drafted `pi-spec`/`pi-original` fence line is renamed to its `-example`
 * form first (`renameDraftedPiFences`), and the last step is `finalBodyInvariant`: the
 * filled body holds exactly the planner's live blocks, each read back, or the plan is
 * refused (`PlanProseRefused`); nothing files it otherwise. A prose slot that leaves a
 * fence open (`unbalanced`) throws `PlanProseRefused` before anything is placed.
 */
export function templateLayout(template: PlanTemplate): PlanBodyLayout {
  return (parts) => {
    const { original } = parts;
    // Every CR is LF (a lone CR breaks a line on GitHub), and the hidden characters go
    // before anything reads the drafted text: the neutraliser, the placer, the prose checks
    // and GitHub read the same fences. The original is not in it: rendered apart, verbatim.
    // Then no drafted fence keeps a block's label, at any depth, original or not.
    const drafted = joinSections([parts.drafted, ...parts.disclosures]) + parts.images;
    const assembled = renameDraftedPiFences(stripHidden(drafted.replace(/\r\n?/g, "\n")), refused);
    let prose = assembled;
    let contract = "";
    let spec: PiSpec | undefined;
    if (parts.contract) {
      const { type, title, reservation } = parts.contract;
      const ref = original ? { id: original.id, sha256: original.sha256 } : undefined;
      const placed = placePiSpecSection(assembled, type, title, undefined, ref, reservation);
      // As the placer writes it: its blank-line runs folded to one, so a section with a
      // readiness line (a size-L or not-ready contract) is still found at the top.
      const section = placed.spec
        ? renderPiSpecSection(placed.spec).replace(/\n{3,}(?=\S)/g, "\n\n")
        : "";
      if (placed.omitted === undefined && section !== "" && placed.body.startsWith(section)) {
        contract = section;
        prose = placed.body.slice(section.length);
        spec = placed.spec;
      } else {
        const omission = takeParagraphs(disclosedWithoutBlock(placed.body, title), [
          PI_SPEC_OMISSION_PREFIX,
        ]);
        prose = omission.text;
        contract = omission.taken.join("\n\n");
      }
    }
    const notes = takeParagraphs(prose, DRIVER_NOTE_PREFIXES);
    const has = slotsOf(template);
    const named = slotParts(notes.text, has, spec);
    const slotted = {
      ...named,
      // A driver note is escaped as the prose is: a real one holds no `<`.
      rest: joinSections([named.rest, ...notes.taken.map(escapeProse)]),
      contract,
      original: original ? renderOriginalBlock(original) : "",
    };
    for (const slot of has) {
      const why = MACHINE_SLOTS.includes(slot) ? undefined : unbalanced(slotted[slot]);
      if (why)
        throw new PlanProseRefused(`the plan's prose is refused: the {{${slot}}} section ${why}`);
    }
    return finalBodyInvariant(
      wrapped(fill(template, slotted), parts.provenance),
      spec,
      original,
      refused,
    );
  };
}
