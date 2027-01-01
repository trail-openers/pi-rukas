/**
 * plan-pi-spec-reservation — arithmetic bounds for the post-fit spec block.
 *
 * The fitter runs before the placer, so it cannot measure the final render. This
 * module derives that hold-back from the mapped fields instead: the same heading,
 * JSON structure, criterion overhead, escaping ceiling, readiness note and
 * omission-line ceilings as the renderer. It never renders a spec or calls the
 * drafter; the placer still measures and refuses an over-ceiling render.
 */
import { SPEC_INFO } from "./lean/spec.ts";
import type { PiSpec } from "./lean/spec.ts";
import {
  CRITERION_MAX_CHARS,
  MAX_CRITERIA,
  PROBLEM_MAX_CHARS,
  criterionText,
  neutraliseFenceRuns,
  oneLine,
  piSpecFromBullets,
  sizeOf,
} from "./pi-spec-map.ts";
import {
  criteriaBullets,
  criteriaBulletsForReservation,
  descriptorProblem,
} from "./plan-pi-spec-descriptor.ts";
import { depthZeroLines, opensFenceWith } from "./plan-pi-spec-fences.ts";
import { draftedPiLabelGrowth as broadLabelGrowth } from "./plan-template-final.ts";
import type { PlanType } from "./plan-types.ts";
import { GATE_RESOLUTION_MARKER } from "./plan-writeback.ts";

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

/** The problem field comes from the `Descriptor:` line (title fallback). */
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
export const JSON_ESCAPE_FACTOR = 2;

/** `AC` and the digits of the largest embedded index. */
export const CRITERION_ID_MAX_CHARS = 2 + String(PI_SPEC_MAX_CRITERIA).length;

/**
 * One criterion's JSON at indent 2, with its id at its widest and its text empty:
 * the `{` line (6), `"id"` (13 + id + 3), `"text"` (15 + 3), `"verify": "test"` (23),
 * and the `},` close (7). Quotes and separators are counted; the text is not.
 */
export const CRITERION_JSON_OVERHEAD = 70 + CRITERION_ID_MAX_CHARS;

/**
 * The block's JSON with the problem and every text empty: the opening brace (2),
 * the `"problem"` line (17), the `"criteria": [` line (16), the array close (5),
 * the `"size"` line (14) and the closing brace (1).
 */
export const JSON_FIXED_CHARS = 55;

/**
 * The readiness note at its widest: `\n\n` and the prefix and a space, the three
 * rules of `READINESS_RULE_MAX_CHARS` joined by `; `, and the closing newline. The
 * note is the one part of the section a failed rule can widen, so it is bounded
 * here rather than assumed to be one line.
 */
export const READINESS_NOTE_MAX_CHARS =
  2 +
  PI_SPEC_READINESS_PREFIX.length +
  1 +
  READINESS_NOTE_MAX_RULES * READINESS_RULE_MAX_CHARS +
  (READINESS_NOTE_MAX_RULES - 1) * 2 +
  1;

/**
 * The optional `"original": {"id", "sha256"}` at its widest (`plan --original`): the
 * comma and line break after `size`, then the field at indent 2, with a 64-char id and
 * the 64 hex digits. Both are minted (plan-original.ts) and need no escape.
 */
export const ORIGINAL_REF_MAX_CHARS =
  2 +
  JSON.stringify({ original: { id: "x".repeat(64), sha256: "0".repeat(64) } }, null, 2).length -
  4;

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

/** The width of the omission line: its prefix, a clipped reason, and the join. */
export const PI_SPEC_OMISSION_LINE_MAX_CHARS =
  PI_SPEC_OMISSION_PREFIX.length + 1 + PI_SPEC_OMISSION_REASON_MAX_CHARS + 2;

/** JSON's width for one string, without rendering the containing spec. */
function jsonStringWidth(s: string): number {
  let width = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 0x22 || code === 0x5c) width += 2;
    else if (code < 0x20) {
      width +=
        code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 2 : 6;
    } else if (code >= 0xd800 && code <= 0xdbff) {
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

/** The original reference's exact JSON contribution, including escaped caller text. */
function originalRefWidth(original: PiSpec["original"] | undefined): number {
  if (!original) return 0;
  return (
    ORIGINAL_REF_MAX_CHARS + jsonStringWidth(original.id) + jsonStringWidth(original.sha256) - 128
  );
}

/**
 * Upper-bound a mapped section without rendering it. `criterionTexts` are
 * possible drafted bullets, not necessarily the first twelve of one render:
 * compaction can expose a different set. The widest twelve are reserved, plus
 * one worst-case row for a small corrective write-back. The caller caps the
 * result at the placer's hard section ceiling.
 */
export function reservationForSpec(
  spec: PiSpec,
  original: PiSpec["original"] | undefined,
  criterionTexts: readonly string[],
  problemWidth = jsonStringWidth(spec.problem),
): number {
  const reservationTexts =
    criterionTexts.length === 0
      ? criterionTexts
      : [...criterionTexts, "\\".repeat(CRITERION_MAX_CHARS)];
  const note = sizeOf(reservationTexts.length) === "L" ? READINESS_NOTE_MAX_CHARS : 1;
  const widths = reservationTexts
    .map((text) => {
      const mapped = criterionText(text);
      return CRITERION_JSON_OVERHEAD + jsonStringWidth(mapped);
    })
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
    originalRefWidth(original ?? spec.original) +
    problemWidth +
    criteriaWidth
  );
}

/** Width added by both drafted-label renamers, without rendering the spec block. */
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
 * Whether angle items or finding prose can change a fence between budget
 * renders. A short item in a section that fits both caps is stable; a clipped
 * item, a cap-dropped item, or clipped finding prose is not. The caller uses
 * this to broaden the reservation candidates, never to render another draft.
 */
export function hasClippableFenceInDraft(
  items: readonly { kind: string; text: string }[],
  prose: readonly { text: string; clippable: boolean }[],
  budget: { itemClipChars: number; maxItemsPerSection: number },
): boolean {
  const fence = /^(?: {0,3})(?:`{3,}|~{3,})/m;
  if (
    prose.some(
      (line) => line.clippable && line.text.length > budget.itemClipChars && fence.test(line.text),
    )
  ) {
    return true;
  }
  for (const kind of new Set(items.map((item) => item.kind))) {
    const group = items.filter((item) => item.kind === kind);
    if (!group.some((item) => fence.test(item.text))) continue;
    if (kind === "out-of-scope") {
      if (group.some((item) => fence.test(item.text) && item.text.length > budget.itemClipChars)) {
        return true;
      }
    } else if (
      group.length > budget.maxItemsPerSection ||
      group.some((item) => item.text.length > budget.itemClipChars)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a fence can be changed by a render-budget pass. Prior-context
 * inventory is not clipped itself, but a later clipped item can supply its
 * closing fence; a fence wholly inside the prior region cannot change alone.
 */
export function hasClippableFence(body: string, before?: string): boolean {
  const fenceOpen = /^(?: {0,3})(?:`{3,}|~{3,})/;
  const lines = body.split(/\r?\n/);
  let end = lines.length;
  if (before !== undefined) {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i] === `## ${before}`) {
        end = i;
        break;
      }
    }
  }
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
      index < end &&
      fenceOpen.test(line) &&
      (priorStart < 0 || index < priorStart || index >= priorEnd),
  );
}

/** Whether a body carries a gate-writeback bullet that needs a final width check. */
export function hasCorrectiveWriteback(body: string): boolean {
  return body.includes(GATE_RESOLUTION_MARKER);
}

/** Remove gate-writeback bullets when reconstructing the pre-writeback input. */
export function withoutCorrectiveWriteback(body: string): string {
  const marker = `- ${GATE_RESOLUTION_MARKER}`;
  return body
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(marker))
    .join("\n");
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

/**
 * The width the budget fitter holds back for the post-fit block and its possible
 * omission line. With no body, retain the old conservative ceiling for callers
 * that do not have a draft. A drafted body gets a pure arithmetic bound from its
 * visible and possible criteria; no spec render is performed. Phase 3 supplies
 * a complete raw-candidate list and disables the body's fence-blind reading so
 * unrelated closed samples are not charged twice.
 */
export function piSpecReservation(
  type: PlanType,
  body?: string,
  title?: string,
  original?: PiSpec["original"],
  additionalCriteria?: readonly string[],
  includePossibleBody = true,
): number {
  if (type === "epic" || type === "spike") return 0;
  if (body === undefined) return PI_SPEC_SECTION_MAX_CHARS + 2 + PI_SPEC_OMISSION_LINE_MAX_CHARS;

  const visible = criteriaBullets(body);
  const fenced = hasClippableFence(body);
  const possibleBody = fenced ? criteriaBulletsForReservation(body) : visible;
  const bodyBullets = includePossibleBody
    ? mergeReservationBullets(visible, possibleBody)
    : visible;
  const bullets =
    additionalCriteria === undefined
      ? bodyBullets
      : mergeReservationBullets(bodyBullets, additionalCriteria, true);
  const omission = 2 + PI_SPEC_OMISSION_LINE_MAX_CHARS + draftedPiLabelGrowth(body);
  const problem = descriptorProblem(body) || title || "";
  if (problem.trim() === "") return omission;
  // An over-bound bullet drops the whole block instead of filing a clipped
  // criterion. Keep its width out of the section term; the omission term still
  // covers that render, while valid alternative renders keep their block bound.
  const fileable = bullets.filter(
    (bullet) => neutraliseFenceRuns(oneLine(bullet)).length <= CRITERION_MAX_CHARS,
  );
  const spec = piSpecFromBullets(problem, fileable);
  if (!spec) return omission;
  const section = Math.min(
    PI_SPEC_SECTION_MAX_CHARS,
    reservationForSpec(
      spec,
      original,
      fileable,
      fenced ? JSON_ESCAPE_FACTOR * PI_SPEC_PROBLEM_MAX_CHARS : jsonStringWidth(spec.problem),
    ),
  );
  return section + omission;
}
