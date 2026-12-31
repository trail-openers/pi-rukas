/**
 * plan-pi-spec-reservation — arithmetic upper bounds for the post-fit spec block.
 *
 * The fitter runs before the placer, so it cannot measure the block it will append.
 * This module derives that hold-back from the mapped fields instead: the same
 * heading, JSON structure, criterion overhead, JSON escape factor, readiness note
 * and omission-line ceilings as the renderer, with the actual problem and criteria
 * widths substituted for the twelve-criterion worst case. It deliberately does not
 * call `renderPiSpecSection` or `draftSpec`; the placer still measures and refuses
 * an over-ceiling render before filing.
 */
import { SPEC_INFO } from "./lean/spec.ts";
import type { PiSpec } from "./lean/spec.ts";
import { CRITERION_MAX_CHARS, MAX_CRITERIA, PROBLEM_MAX_CHARS, sizeOf } from "./pi-spec-map.ts";
import { GATE_RESOLUTION_MARKER } from "./plan-writeback.ts";

export { draftedPiLabelGrowth } from "./plan-template-final.ts";

/** Whether a body carries a gate-writeback bullet that may need a final reservation check. */
export function hasCorrectiveWriteback(body: string): boolean {
  return body.includes(GATE_RESOLUTION_MARKER);
}

/** Remove gate-writeback bullets when reconstructing the pre-writeback reservation input. */
export function withoutCorrectiveWriteback(body: string): string {
  const marker = `- ${GATE_RESOLUTION_MARKER}`;
  return body
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(marker))
    .join("\n");
}

/** The section heading the block renders under. */
export const PI_SPEC_HEADING = "## Spec (pi-spec v1)";

/** Prefix of the operator-visible readiness line. */
export const PI_SPEC_READINESS_PREFIX = "pi-spec readiness:";

/**
 * Prefix of the disclosure line a body files with when its block was left out.
 * Plain text at the end of the body, above any Open points section, never a
 * heading: the block's absence is a fact the operator reads, not a section they
 * skim past.
 */
export const PI_SPEC_OMISSION_PREFIX = "pi-spec block omitted:";

/** The problem field comes from the `Descriptor:` line (title fallback), and never renders longer than this. */
export const PI_SPEC_PROBLEM_MAX_CHARS = PROBLEM_MAX_CHARS;

/** The most criteria the block embeds; the size band still counts the original. */
export const PI_SPEC_MAX_CRITERIA = MAX_CRITERIA;

/** One criterion's text never renders longer. */
export const PI_SPEC_CRITERION_MAX_CHARS = CRITERION_MAX_CHARS;

/** An omission reason is clipped to this, like every other field the disclosure carries. */
export const PI_SPEC_OMISSION_REASON_MAX_CHARS = 200;

/** The most failed rules the readiness note prints, and how long one may be. */
export const READINESS_NOTE_MAX_RULES = 3;
export const READINESS_RULE_MAX_CHARS = 120;

/**
 * `renderPiSpec` is `JSON.stringify` at indent 2: one UTF-16 unit is one character,
 * except a quote or a backslash (two). The units that would take six (a control
 * character, a lone surrogate) are replaced by `oneLine` before any clip, and a valid
 * surrogate pair is written raw, so two is the worst a clipped unit can cost.
 */
const JSON_ESCAPE_FACTOR = 2;

/** `AC` and the digits of the largest embedded index: the widest id a block carries. */
const CRITERION_ID_MAX_CHARS = 2 + String(PI_SPEC_MAX_CRITERIA).length;

/**
 * One criterion's JSON at indent 2, with its id at its widest and its text empty:
 * the `{` line (6), `"id"` (13 + id + 3), `"text"` (15 + 3), `"verify": "test"` (23),
 * and the `},` close (7). Quotes and separators are counted; the text is not.
 */
const CRITERION_JSON_OVERHEAD = 70 + CRITERION_ID_MAX_CHARS;

/**
 * The block's JSON with the problem and every text empty: the opening brace (2),
 * the `"problem"` line (17), the `"criteria": [` line (16), the array close (5),
 * the `"size"` line (14) and the closing brace (1).
 */
const JSON_FIXED_CHARS = 55;

/**
 * The readiness note at its widest: `\n\n` and the prefix and a space, the three
 * rules of `READINESS_RULE_MAX_CHARS` joined by `; `, and the closing newline. The
 * note is the one part of the section a failed rule can widen, so it is bounded
 * here rather than assumed to be one line.
 */
const READINESS_NOTE_MAX_CHARS =
  2 +
  PI_SPEC_READINESS_PREFIX.length +
  1 +
  READINESS_NOTE_MAX_RULES * READINESS_RULE_MAX_CHARS +
  (READINESS_NOTE_MAX_RULES - 1) * 2 +
  1;

/**
 * The optional `"original": {"id", "sha256"}` at its widest (`plan --original`): the
 * comma and line break after `size`, then the field at indent 2, with a 64-char id and
 * the 64 hex digits. This is the base for normally minted references; typed
 * caller-supplied refs are adjusted by their measured JSON width below.
 */
const ORIGINAL_REF_MAX_CHARS =
  2 +
  JSON.stringify({ original: { id: "x".repeat(64), sha256: "0".repeat(64) } }, null, 2).length -
  4;
const ORIGINAL_REF_JSON_WIDTH = JSON.stringify(
  { original: { id: "x".repeat(64), sha256: "0".repeat(64) } },
  null,
  2,
).length;

/**
 * The ceiling the rendered section stays under — and so the most the reservation
 * can ever cost the fitter. Counted in UTF-16 units, the units `.length` counts.
 *
 * Each term is one piece of the section as it is written: the heading and the
 * blank line under it, the fence open (`` ```pi-spec v1\n ``), the JSON structure,
 * the fence close, the newline before the note, the note, then the two clipped
 * fields at `JSON_ESCAPE_FACTOR`, and every criterion's structure and text.
 *
 * The sibling smoke tests render the worst case (every unit a quote or a backslash,
 * the two that JSON doubles) and assert it sits under this number, so widening a bound
 * fails a test instead of quietly widening the reservation. `placePiSpecSection`
 * still MEASURES the render and refuses it when it is over, so a mis-derived
 * ceiling cannot file an over-budget body.
 */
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

/** The width of the omission line: its prefix, a reason clipped to the reason bound, and the join. */
export const PI_SPEC_OMISSION_LINE_MAX_CHARS =
  PI_SPEC_OMISSION_PREFIX.length + 1 + PI_SPEC_OMISSION_REASON_MAX_CHARS + 2;

/**
 * Upper-bound the rendered section for a mapped spec without rendering it.
 *
 * Mapper-produced specs have valid positional ids and `verify: "test"`; their only
 * readiness failure is size L. A ready note is one newline, while an L note uses
 * the existing three-rule ceiling. The widest id overhead is used for every
 * criterion, so the arithmetic remains an upper bound for AC1 through AC12. The
 * widest twelve possible drafted texts are reserved so a compaction render cannot
 * introduce a later, wider bullet into the block.
 */
export function reservationForSpec(
  spec: PiSpec,
  original: PiSpec["original"] | undefined,
  criterionTexts: readonly string[],
  problemWidth = spec.problem.length,
): number {
  // Keep the minted-reference ceiling in the base reservation, then pay the
  // exact JSON width delta for a caller-supplied typed ref. Unlike the mapper's
  // sanitized fields, its id and hash are not restricted by the PiSpec type:
  // control characters and lone surrogates can cost six units per UTF-16 unit.
  const originalRef =
    ORIGINAL_REF_MAX_CHARS +
    (original
      ? Math.max(0, JSON.stringify({ original }, null, 2).length - ORIGINAL_REF_JSON_WIDTH)
      : 0);
  // Compaction can expose more bullets than this render embedded. Reserve the
  // readiness note for the largest possible count, not just this spec's band.
  const note = sizeOf(criterionTexts.length) === "L" ? READINESS_NOTE_MAX_CHARS : 1;
  // Compaction can change which bullets survive, including bullets beyond the
  // embedded cap. Reserve the widest possible set of twelve rather than assuming
  // the first twelve of this particular render are the only ones the placer can carry.
  const widths = criterionTexts.map(
    (text) => CRITERION_JSON_OVERHEAD + JSON_ESCAPE_FACTOR * text.length,
  );
  const criteriaWidth = widths
    .sort((a, b) => b - a)
    .slice(0, PI_SPEC_MAX_CRITERIA)
    .reduce((width, criterion) => width + criterion, 0);
  return (
    PI_SPEC_HEADING.length +
    2 +
    (3 + SPEC_INFO.length + 1) +
    JSON_FIXED_CHARS +
    4 +
    1 +
    note +
    originalRef +
    JSON_ESCAPE_FACTOR * problemWidth +
    criteriaWidth
  );
}
