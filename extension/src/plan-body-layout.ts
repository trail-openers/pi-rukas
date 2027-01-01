/**
 * plan-body-layout — the seam between the parts of a filed plan body and the
 * layout that arranges them.
 *
 * The pipeline builds every part long before the body is filed: the drafted
 * sections (after the gap-gate write-back, the Open Questions slot and the budget
 * fitter), the disclosure sections, the image links, the ticket type and title the
 * `pi-spec v1` block is derived from, and the caller's provenance. A layout is the
 * one function that turns those parts into the body that is filed or shown, so the
 * arrangement lives in one place and nothing upstream depends on it.
 *
 * `DEFAULT_PLAN_LAYOUT` is today's arrangement, byte for byte, and the one used
 * unless the caller passes a template (`plan --template`, plan-template.ts). The
 * drafted sections and every disclosure joined by a blank line, the image links
 * after them, the contract block placed at the TOP and read back, and the
 * provenance wrapped around the whole (italic line first, marker last).
 * `test-plan-layout-default.ts` holds it to the bytes the assembly filed before the
 * seam existed.
 */
import { withLineAboveOpenPoints } from "./open-points-contract.ts";
import { type PlanOriginal, renderOriginalSection, withOriginalReadBack } from "./plan-original.ts";
import {
  PI_SPEC_OMISSION_PREFIX,
  placePiSpecSection,
  renderPiSpecSection,
} from "./plan-pi-spec.ts";
import { type PlanProvenance, provenanceLineOf, withProvenance } from "./plan-provenance.ts";
import { neutraliseDraftedPiLabels } from "./plan-template-final.ts";
import type { PlanType } from "./plan-types.ts";

/** Everything a layout arranges, each part already rendered by its own owner. */
export interface PlanBodyParts {
  /** The drafted sections, after the write-back, the Open Questions slot and the fitter. */
  drafted: string;
  /**
   * The disclosure sections in filing order (residual findings, open points, base
   * fallback, duplicate exclusions); "" for one that does not apply.
   */
  disclosures: string[];
  /** The image-links section, with its own leading blank lines; "" when none. */
  images: string;
  /**
   * #1883: what the `pi-spec v1` block is derived from, plus its fitter
   * reservation. Absent = no block, the pre-#1883 call shape, which files the
   * body without one.
   */
  contract: { type: PlanType; title: string; reservation?: number } | undefined;
  /** The caller's provenance, wrapped around the whole body; absent = none. */
  provenance: PlanProvenance | undefined;
  /** The person's request, kept verbatim (`plan --original`, plan-original.ts); absent = none. */
  original?: PlanOriginal;
}

/** A layout: the parts in, the body to file or show out. */
export type PlanBodyLayout = (parts: PlanBodyParts) => string;

/** Sections joined by one blank line, the empty ones left out. */
export function joinSections(sections: string[]): string {
  return sections.filter(Boolean).join("\n\n");
}

/**
 * The body with the original's folded section on top (no contract above it), or right
 * after the contract `section` the body opens with. Unchanged without an original.
 */
function withOriginal(body: string, original: PlanOriginal | undefined, section = ""): string {
  if (!original) return body;
  const at = section === "" ? 0 : body.indexOf(section) + section.length;
  const tail = body.slice(at).replace(/^\n+/, "");
  const head = section === "" ? "" : `${body.slice(0, at).trimEnd()}\n\n`;
  return `${head}${renderOriginalSection(original)}\n${tail === "" ? "" : `\n${tail}`}`;
}

/**
 * Today's layout of a filed plan body. With an original (`plan --original`) its folded
 * block follows the contract, and the final body is read back for it.
 */
export const DEFAULT_PLAN_LAYOUT: PlanBodyLayout = (parts) =>
  withOriginalReadBack(defaultBody(parts), parts.original);

function defaultBody(parts: PlanBodyParts): string {
  const { contract, provenance, original } = parts;
  // #3256: no drafted line keeps a `pi-spec` or `pi-original` label, with or without an
  // original and whether or not a contract is placed, so only the planner's own blocks
  // are live. A body with no such label is unchanged.
  const assembled = neutraliseDraftedPiLabels(
    joinSections([parts.drafted, ...parts.disclosures]) + parts.images,
  );
  // #1883: the block is placed HERE — after every drafted section, every
  // disclosure and the image links, and immediately before `withProvenance`
  // wraps the provenance marker — because this is the ONE home for the filed
  // body: the compaction fitter and every section renderer run long before it,
  // so nothing can trim the block once it is here. `codeAppendReservation`
  // (plan-driver-phase3.ts) is what paid for its width out of the body budget
  // BEFORE drafting ran, the same way it reserves the marker — that is the whole
  // of the budget story: the block is invisible to compaction because it is
  // written after compaction, and it is guaranteed to fit because its width was
  // subtracted from the budget first.
  //
  // It is placed at the TOP of that assembled body (above every drafted section,
  // so prose below cannot open a fence that swallows it), and read back before it
  // is trusted.
  //
  // The placer is called with the provenance line (or nothing) and the wrapper is
  // applied by the SAME branch, so the two never disagree about who prepends the
  // italic line: `withProvenance` prepends it unconditionally, and the placer's
  // `trimStart` would eat the copy it prepends — leaving it doubled — unless the
  // placer is told the line is coming. Handed in, the placer emits it once and the
  // wrapper leaves it. Either way the line is FIRST and the HTML marker LAST.
  if (contract === undefined) {
    // An absent contract is a call site that has not been updated: the pre-#1883
    // shape, so the wrapper runs exactly as it always did — no block, no line,
    // body byte-identical.
    return withProvenance(withOriginal(assembled, original), provenance);
  }
  const { type, title, reservation } = contract;
  const ref = original ? { id: original.id, sha256: original.sha256 } : undefined;
  const placed = provenance
    ? placePiSpecSection(assembled, type, title, provenanceLineOf(provenance), ref, reservation)
    : placePiSpecSection(assembled, type, title, undefined, ref, reservation);
  if (placed.omitted === undefined) {
    const body = placed.spec
      ? withOriginal(placed.body, original, renderPiSpecSection(placed.spec))
      : placed.body;
    // The placer wrote the block at the top. When there is no provenance its body
    // IS the filing. When there is provenance, the placer also emitted the italic
    // line — so the body it returned has that line as its FIRST line and the
    // `withProvenance` wrapper below would prepend a SECOND copy. The wrapper is
    // therefore run on the body WITHOUT the placer's copy: it re-adds the identical
    // line first and appends the marker last, so both of its own rules still hold
    // (the italic line first, the marker last, and `provenanceReservation` remains
    // the only width story) while the placer's `trimStart` rule is preserved.
    if (!provenance) return body;
    return withProvenance(body.slice(provenanceLineOf(provenance).length + 2), provenance);
  }
  return withProvenance(
    withOriginal(disclosedWithoutBlock(placed.body, title), original),
    provenance,
  );
}

/**
 * The body the placer returned when it wrote no block: nothing to contract (an epic,
 * a spike, no criteria), a block over its ceiling, or a failed read-back. The placer
 * returned the body unchanged in the first two cases and with the disclosure line
 * already on it in the last — except that an EMPTY title (present but blank) is a
 * real failure to contract and must be disclosed here, as a spec whose `problem` is
 * empty would not parse.
 */
export function disclosedWithoutBlock(body: string, title: string): string {
  return title.trim() === "" && !body.includes(PI_SPEC_OMISSION_PREFIX)
    ? withLineAboveOpenPoints(
        body,
        `${PI_SPEC_OMISSION_PREFIX} no issue title to state the problem`,
      )
    : body;
}
