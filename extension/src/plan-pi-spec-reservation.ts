/**
 * plan-pi-spec-reservation — arithmetic bounds for the post-fit spec block.
 *
 * The fitter runs before the placer, so it cannot measure the block it will
 * append. This module derives that hold-back from the mapped fields instead:
 * the same heading, JSON structure, criterion overhead, JSON escape factor,
 * readiness note and omission-line ceilings as the renderer, with the actual
 * problem and criteria widths substituted for the twelve-criterion worst case.
 * It deliberately does not call `renderPiSpecSection` or `draftSpec`; the
 * placer still measures and refuses an over-ceiling render before filing.
 */
import { SPEC_INFO } from "./lean/spec.ts";
import type { PiSpec } from "./lean/spec.ts";
import { CRITERION_MAX_CHARS, MAX_CRITERIA, PROBLEM_MAX_CHARS, sizeOf } from "./pi-spec-map.ts";
import { depthZeroLines, opensFenceWith } from "./plan-pi-spec-fences.ts";
import { draftedPiLabelGrowth as broadLabelGrowth } from "./plan-template-final.ts";

/** The section heading the block renders under. */
export const PI_SPEC_HEADING = "## Spec (pi-spec v1)";

/** Prefix of the operator-visible readiness line. */
export const PI_SPEC_READINESS_PREFIX = "pi-spec readiness:";

/** Prefix of the disclosure line a body files with when its block was left out. */
export const PI_SPEC_OMISSION_PREFIX = "pi-spec block omitted:";

/** The problem field comes from the `Descriptor:` line (title fallback). */
export const PI_SPEC_PROBLEM_MAX_CHARS = PROBLEM_MAX_CHARS;

/** The most criteria the block embeds; the size band still counts the original. */
export const PI_SPEC_MAX_CRITERIA = MAX_CRITERIA;

/** One criterion's text never renders longer. */
export const PI_SPEC_CRITERION_MAX_CHARS = CRITERION_MAX_CHARS;

/** An omission reason is clipped to this, like every other field it carries. */
export const PI_SPEC_OMISSION_REASON_MAX_CHARS = 200;

/** The most failed rules the readiness note prints, and how long one may be. */
export const READINESS_NOTE_MAX_RULES = 3;
export const READINESS_RULE_MAX_CHARS = 120;

/**
 * `renderPiSpec` is `JSON.stringify` at indent 2: one UTF-16 unit is one
 * character, except a quote or a backslash (two). Control characters and lone
 * surrogates are replaced by the mapper before any field is clipped.
 */
export const JSON_ESCAPE_FACTOR = 2;

/** `AC` and the digits of the largest embedded index: the widest id a block carries. */
export const CRITERION_ID_MAX_CHARS = 2 + String(PI_SPEC_MAX_CRITERIA).length;

/** One criterion's JSON at indent 2, with its id at its widest and text empty. */
export const CRITERION_JSON_OVERHEAD = 70 + CRITERION_ID_MAX_CHARS;

/** The block's JSON with the problem and every text empty. */
export const JSON_FIXED_CHARS = 55;

/** The readiness note at its widest, including its surrounding newlines. */
export const READINESS_NOTE_MAX_CHARS =
  2 +
  PI_SPEC_READINESS_PREFIX.length +
  1 +
  READINESS_NOTE_MAX_RULES * READINESS_RULE_MAX_CHARS +
  (READINESS_NOTE_MAX_RULES - 1) * 2 +
  1;

/** The optional original reference at its widest, for normally minted values. */
export const ORIGINAL_REF_MAX_CHARS =
  2 +
  JSON.stringify({ original: { id: "x".repeat(64), sha256: "0".repeat(64) } }, null, 2).length -
  4;

/** The ceiling the rendered section stays under, in UTF-16 units. */
export const PI_SPEC_SECTION_MAX_CHARS =
  PI_SPEC_HEADING.length +
  2 +
  (3 + SPEC_INFO.length + 1) +
  JSON_FIXED_CHARS +
  4 +
  1 +
  READINESS_NOTE_MAX_CHARS +
  ORIGINAL_REF_MAX_CHARS +
  JSON_ESCAPE_FACTOR * PI_SPEC_PROBLEM_MAX_CHARS +
  PI_SPEC_MAX_CRITERIA *
    (CRITERION_JSON_OVERHEAD + JSON_ESCAPE_FACTOR * PI_SPEC_CRITERION_MAX_CHARS);

/** The width of the omission line: its prefix, a reason clipped to its bound, and the join. */
export const PI_SPEC_OMISSION_LINE_MAX_CHARS =
  PI_SPEC_OMISSION_PREFIX.length + 1 + PI_SPEC_OMISSION_REASON_MAX_CHARS + 2;

/** The JSON width of a string, without rendering the containing spec. */
function jsonStringWidth(s: string): number {
  let width = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 0x22 || code === 0x5c) width += 2;
    else if (code < 0x20)
      width +=
        code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 2 : 6;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        width += 2;
        i++;
      } else width += 6;
    } else if (code >= 0xdc00 && code <= 0xdfff) width += 6;
    else width += 1;
  }
  return width;
}

/** The original reference's JSON width, including caller-supplied control characters. */
function originalRefWidth(original: PiSpec["original"] | undefined): number {
  if (!original) return 0;
  return (
    ORIGINAL_REF_MAX_CHARS + jsonStringWidth(original.id) + jsonStringWidth(original.sha256) - 128
  );
}

/**
 * Upper-bound the rendered section for a mapped spec without rendering it.
 * The widest twelve possible texts are reserved so a later budget render cannot
 * introduce a wider bullet into the block. One further worst-case criterion
 * covers a small corrective writeback; the readiness note is paid for when the
 * possible original set is large enough to make the spec size L.
 */
export function reservationForSpec(
  spec: PiSpec,
  original: PiSpec["original"] | undefined,
  criterionTexts: readonly string[],
  problemWidth = spec.problem.length,
): number {
  // A corrective gate re-draft can append criteria after the fitter computed
  // this hold-back. Pay for one worst-case criterion so a small writeback keeps
  // its block; the placer still fails closed for a larger writeback.
  const reservationTexts =
    criterionTexts.length === 0
      ? criterionTexts
      : [...criterionTexts, "\\".repeat(CRITERION_MAX_CHARS)];
  const note = sizeOf(reservationTexts.length) === "L" ? READINESS_NOTE_MAX_CHARS : 1;
  const widths = reservationTexts
    .map((text) => CRITERION_JSON_OVERHEAD + JSON_ESCAPE_FACTOR * text.length)
    .sort((a, b) => b - a)
    .slice(0, PI_SPEC_MAX_CRITERIA);
  const criteriaWidth = widths.reduce((width, criterion) => width + criterion, 0);
  return (
    PI_SPEC_HEADING.length +
    2 +
    (3 + SPEC_INFO.length + 1) +
    JSON_FIXED_CHARS +
    4 +
    1 +
    note +
    originalRefWidth(original) +
    JSON_ESCAPE_FACTOR * problemWidth +
    criteriaWidth
  );
}

/**
 * Width added by the drafted-label renamers, without rendering the spec block.
 * The default layout applies the broad renamer and the placer applies the narrow
 * one; paying for both is conservative for either placement path.
 */
export function draftedPiLabelGrowth(body: string): number {
  const lines = body.split("\n");
  const top = depthZeroLines(lines);
  let narrow = 0;
  for (let i = 0; i < lines.length; i++) {
    if (top[i] === true && opensFenceWith(lines[i] as string, SPEC_INFO)) {
      narrow += "-example".length;
    }
  }
  return broadLabelGrowth(body) + narrow;
}

/**
 * Whether a fence can be changed by a render-budget pass. Prior-context
 * inventory is operator text and is never clipped, so a fence there cannot
 * expose a different set of criteria during compaction. Fences in the other
 * sections can be clipped, and the fence-blind reading stays conservative.
 */
export function hasClippableFence(body: string): boolean {
  const fenceOpen = /^(?: {0,3})(?:`{3,}|~{3,})/;
  const lines = body.split(/\r?\n/);
  const priorStart = lines.findIndex((line) => line === "## Prior context inventory");
  const technicalStart =
    priorStart < 0
      ? -1
      : lines.findIndex((line, index) => index > priorStart && line === "## Technical context");
  const nextSection =
    priorStart < 0
      ? -1
      : lines.findIndex((line, index) => index > priorStart && line.startsWith("## "));
  const priorEnd =
    technicalStart >= 0 ? technicalStart : nextSection >= 0 ? nextSection : lines.length;
  return lines.some(
    (line, index) =>
      fenceOpen.test(line) && (priorStart < 0 || index < priorStart || index >= priorEnd),
  );
}

/** Merge two readings, optionally adding independent occurrences. */
export function mergeReservationBullets(
  visible: readonly string[],
  possible: readonly string[],
  additive = false,
): string[] {
  const visibleCounts = new Map<string, number>();
  const possibleCounts = new Map<string, number>();
  for (const bullet of visible) visibleCounts.set(bullet, (visibleCounts.get(bullet) ?? 0) + 1);
  for (const bullet of possible) possibleCounts.set(bullet, (possibleCounts.get(bullet) ?? 0) + 1);
  const keys = new Set([...visibleCounts.keys(), ...possibleCounts.keys()]);
  return [...keys].flatMap((bullet) => {
    const visibleCount = visibleCounts.get(bullet) ?? 0;
    const possibleCount = possibleCounts.get(bullet) ?? 0;
    const count = additive ? visibleCount + possibleCount : Math.max(visibleCount, possibleCount);
    return Array.from({ length: count }, () => bullet);
  });
}
