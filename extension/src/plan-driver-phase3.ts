/**
 * plan-driver-phase3 — Phase 3 of the compiled /plan pipeline: draft the body
 * within the forge's character budget.
 *
 * Split out of plan-driver.ts along the 500-line seam (AGENTS.md §12). Owns the
 * `fitDraftToBudget` call — the twelve positional args of `draftSpec`, the
 * provenance reservation, and the `body-too-large` halt the fitter's `tooLarge`
 * branch produces — so the driver keeps the orchestration and this file keeps
 * one deterministic, pure rendering step. The accumulators (`openQuestions`,
 * `outOfScope`) are returned so the Phase-4 corrective re-draft appends to the
 * same arrays it did when the code sat inline.
 */
import type { PlanChildDuration } from "./plan-child-timing.ts";
import type { OperatorDirectives } from "./plan-directives.ts";
import { applyOperatorConflicts } from "./plan-draft-conflicts.ts";
import { applyOperatorDedupe } from "./plan-draft-dedupe.ts";
import type { AngleFindings } from "./plan-draft.ts";
import { draftSpec, itemsByKind, techContextLine } from "./plan-draft.ts";
import { haltResult } from "./plan-driver-halt.ts";
import { angleFailureDetail } from "./plan-findings.ts";
import { type PlanOriginal, originalReservation } from "./plan-original.ts";
import {
  criteriaBullets,
  criteriaBulletsFromItem,
  criteriaBulletsFromOtherItem,
  reservationBulletTexts,
} from "./plan-pi-spec-descriptor.ts";
import {
  hasClippableFence,
  hasClippableFenceInDraft,
  mergeReservationBullets,
  piSpecReservation,
} from "./plan-pi-spec-reservation.ts";
import type { PiSpecDraft } from "./plan-pi-spec.ts";
import { type PlanProvenance, provenanceReservation } from "./plan-provenance.ts";
import { type PlanTemplate, templateReservation } from "./plan-template.ts";
import type { PlanPhaseTiming, PlanResult, PlanType } from "./plan-types.ts";
import { planTitle } from "./plan-types.ts";
import type { OperatorOmission, RenderBudget } from "./plan-validate.ts";
import {
  FORGE_BODY_MAX,
  RENDER_BUDGETS,
  capOperatorItems,
  clipItem,
  clipRef,
  dedupeByNormalised,
  fitDraftToBudget,
  normalisedTextKey,
  operatorAcSource,
} from "./plan-validate.ts";
import { trace } from "./trace.ts";

/** The Phase-3 inputs: what the drafted body is built from. */
export interface Phase3Args {
  type: PlanType;
  descriptor: string;
  title?: string;
  findings: AngleFindings[];
  inventoryContext: { source: string; fact: string }[];
  directives: OperatorDirectives;
  depth: number;
  /** The caller's provenance (#1377) — its rendered size is reserved out of the budget. */
  provenance?: PlanProvenance;
  /** The caller's layout (`plan --template`): its text is reserved out of the budget too. */
  template?: PlanTemplate;
  /** The person's request kept verbatim (`plan --original`): its folded width is reserved too. */
  original?: PlanOriginal;
  /** Only for the halt result's shape. */
  priorContext: { source: string; fact: string }[];
  failedAngles: { name: string; detail: string }[];
  timings: () => PlanPhaseTiming[];
  childDurations?: PlanChildDuration[];
}

/** What the fitter chose: the draft, the budget that fitted it, and the note. */
export interface Phase3Fitted {
  title: string;
  body: string;
  operatorOmitted: OperatorOmission[];
  chosenBudget: RenderBudget;
  /** The pi-spec-only part of the reservation, for final placement checks. */
  specReservation: number;
  compacted: boolean;
  /** Shared with the Phase-4 re-draft: it appends to the same arrays. */
  openQuestions: string[];
  outOfScope: string[];
}

export type Phase3Outcome = { halt: PlanResult } | ({ halt?: undefined } & Phase3Fitted);

/**
 * Draft within the forge body budget (vipune session: four filings hit the
 * 65,536-char wall after clean gates; plan-validate.ts owns the stage-0 /
 * compaction / tooLarge policy).
 *
 * #1377: the caller's provenance lines are appended by code AFTER this fitter,
 * so compaction can never trim them — and to keep the FINAL body inside the
 * forge cap, their rendered size is reserved out of the budget up front
 * (`fitDraftToBudget` compares against BODY_BUDGET minus the reservation). The
 * provenance reservation is 0 with no provenance; the spec reservation is derived
 * separately from the draft. The compaction note and the `filedBodyOf` sections
 * are budgeted exactly as today
 * (BODY_BUDGET's 4,096-char headroom covers them; `validateFinalSpec`'s existing
 * `body-too-large` halt is their bound).
 *
 * #1883: the `## Spec (pi-spec v1)` block is reserved exactly like the marker —
 * code places it AFTER the fitter (plan-pi-spec.ts, at `finalDraftBody`) and
 * compaction never sees it, so nothing can trim it; its criteria-derived upper
 * bound comes out of the budget up front so the FINAL body still fits the forge cap.
 */
/**
 * #1883 — what the budget fitter holds back for the TWO code appends that land
 * AFTER it: the caller's provenance lines (plan-provenance.ts) and the
 * `## Spec (pi-spec v1)` block (plan-pi-spec.ts). Both are placed by code at the
 * one home for the filed body, `finalDraftBody`, so compaction never sees either
 * and nothing can trim them; their width is paid for up front rather than
 * discovered afterwards — that is the whole of the budget story for the block,
 * and it is the same mechanism #1377 uses for the provenance marker. Exported for
 * the budget test, which asserts a fitted body plus its reservation stays under
 * BODY_BUDGET (a reservation nothing checks is a reservation that drifts).
 *
 * The block's reservation is derived from the stage-0 draft and the surviving
 * raw criteria at both budget widths, using the same reader and bounds as the
 * placer, plus the width of the omission line. The stage-0 render is reused by
 * the fitter, so this adds no `draftSpec` call and does not touch the dropped-
 * render holder.
 */
/** The findings left after the same operator filters as `draftSpec`. */
function reservationFindings(args: Phase3Args): AngleFindings[] {
  const conflicts = applyOperatorConflicts(args.findings, args.directives, args.inventoryContext);
  return applyOperatorDedupe(
    conflicts.findings,
    args.directives,
    args.inventoryContext,
    conflicts.endorsed,
  ).findings;
}

function reservationProse(findings: AngleFindings[]) {
  return findings.map((finding) => ({
    text: finding.ok
      ? techContextLine(finding)
      : `- **${finding.name}**: (${angleFailureDetail(finding)} — NOT investigated; treat this surface as unverified)`,
    clippable: finding.ok,
  }));
}

const POTENTIAL_AC_TEXT = /##\s+Acceptance criteria/;

/** AC bullet texts one budget render can retain, including suggested criteria. */
function possibleReservationCriteria(
  args: Phase3Args,
  findings: AngleFindings[],
  budget: RenderBudget,
  fencePossible: (heading?: string) => boolean,
  broadFence: boolean,
  stage0Body: string,
): string[] {
  const operatorRaw = operatorAcSource(args.directives);
  const operator = capOperatorItems(operatorRaw).items;
  const angle = dedupeByNormalised(
    itemsByKind(findings, "acceptance-criterion").map((item) =>
      clipItem(item.text, budget.itemClipChars),
    ),
  );
  const opKeys = new Set(operatorRaw.map(normalisedTextKey));
  const suggested = angle
    .filter((text) => !opKeys.has(normalisedTextKey(text)))
    .slice(0, budget.maxItemsPerSection);
  const angleSelected = operator.length > 0 ? suggested : angle.slice(0, budget.maxItemsPerSection);
  const proseLines = reservationProse(findings);
  const renderedProse = (line: { text: string; clippable: boolean }) =>
    line.clippable ? clipItem(line.text, budget.itemClipChars) : line.text;
  const prose = proseLines.flatMap((line) => {
    const rendered = renderedProse(line);
    return fencePossible("References") && POTENTIAL_AC_TEXT.test(rendered)
      ? criteriaBulletsFromOtherItem(rendered, true)
      : [];
  });
  const broadProse = broadFence
    ? proseLines.flatMap((line) => reservationBulletTexts(renderedProse(line)))
    : [];
  const other = (texts: readonly string[], clippable: boolean, heading?: string): string[] =>
    fencePossible(heading)
      ? texts.flatMap((text) => criteriaBulletsFromOtherItem(text, clippable))
      : [];
  const opPitfalls = capOperatorItems(dedupeByNormalised(args.directives.pitfalls)).items;
  const opTestSurface = capOperatorItems(
    dedupeByNormalised(args.directives.testSurface ?? []),
  ).items;
  const opDecomposition = capOperatorItems(
    dedupeByNormalised(args.directives.decomposition ?? []),
  ).items;
  const opPitfallKeys = new Set(opPitfalls.map(normalisedTextKey));
  const angleEdge = dedupeByNormalised(
    itemsByKind(findings, "edge-case")
      .map((item) => clipItem(item.text, budget.itemClipChars))
      .slice(0, budget.maxItemsPerSection),
  ).filter((text) => !opPitfallKeys.has(normalisedTextKey(text)));
  const angleTestSurface =
    opTestSurface.length === 0
      ? dedupeByNormalised(
          itemsByKind(findings, "test-surface-item")
            .map((item) => clipItem(item.text, budget.itemClipChars))
            .slice(0, budget.maxItemsPerSection),
        )
      : [];
  const angleReferences = dedupeByNormalised(
    itemsByKind(findings, "reference")
      .map((item) => clipRef(item.text, budget.itemClipChars))
      .slice(0, budget.maxItemsPerSection),
  );
  const angleOutOfScope = itemsByKind(findings, "out-of-scope").map((item) =>
    clipItem(item.text, budget.itemClipChars),
  );
  const inventory = fencePossible("References")
    ? args.inventoryContext.flatMap((item) =>
        criteriaBulletsFromOtherItem(`${item.fact} [${item.source}]`, false),
      )
    : [];
  // Fixed sections and disclosures are already in the stage-0 body. When a
  // fence can change, also read every bullet in each budget's variable items;
  // this covers bullets exposed across item and section boundaries.
  const broadItem = (text: string) => reservationBulletTexts(`- ${text}`);
  const broadItems = broadFence
    ? [
        ...angleSelected.flatMap(broadItem),
        ...angleEdge.flatMap(broadItem),
        ...angleTestSurface.flatMap(broadItem),
        ...angleReferences.flatMap(broadItem),
        ...angleOutOfScope.flatMap(broadItem),
      ]
    : [];
  return [
    ...(broadFence ? reservationBulletTexts(stage0Body) : []),
    ...broadProse,
    ...broadItems,
    ...operator.flatMap((text) => criteriaBulletsFromItem(text, false)),
    ...angleSelected.flatMap((text) => criteriaBulletsFromItem(text, true)),
    ...prose,
    ...other(opPitfalls, false, "Edge cases & pitfalls"),
    ...other(angleEdge, true, "Edge cases & pitfalls"),
    ...other(opTestSurface, false, "Test surface"),
    ...other(angleTestSurface, true, "Test surface"),
    ...other(opDecomposition, false, "Operator decomposition"),
    ...other(args.directives.outOfScope, false, "Out of scope"),
    ...other(angleOutOfScope, true, "Out of scope"),
    ...other(angleReferences, true, "References"),
    ...inventory,
  ];
}

/** Keep only candidates not already represented by the first render. */
function additionalReservationBullets(
  visible: readonly string[],
  possible: readonly string[],
): string[] {
  const remaining = new Map<string, number>();
  for (const bullet of visible) remaining.set(bullet, (remaining.get(bullet) ?? 0) + 1);
  return possible.filter((bullet) => {
    const count = remaining.get(bullet) ?? 0;
    if (count === 0) return true;
    remaining.set(bullet, count - 1);
    return false;
  });
}

function isDraft(value: unknown): value is PiSpecDraft {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    "body" in value &&
    "title" in value
  );
}

function isTemplate(value: unknown): value is PlanTemplate {
  return (
    typeof value === "object" &&
    value !== null &&
    "text" in value &&
    "sha256" in value &&
    !("id" in value)
  );
}

function isOriginal(value: unknown): value is PlanOriginal {
  return (
    typeof value === "object" &&
    value !== null &&
    "text" in value &&
    "id" in value &&
    "sha256" in value
  );
}

/**
 * Reserve every code append made after the fitter. The draft-object form is the
 * phase-3 path; the template/original form remains for existing callers.
 */
export function codeAppendReservation(
  provenance: PlanProvenance | undefined,
  type: PlanType,
  draftOrTemplate?: PiSpecDraft | PlanTemplate | string,
  originalOrTemplate?: PlanOriginal | PlanTemplate,
  bodyOrOriginal?: string | PlanOriginal,
): number {
  let draft: PiSpecDraft | undefined;
  let template: PlanTemplate | undefined;
  let original: PlanOriginal | undefined;
  if (isDraft(draftOrTemplate)) {
    draft = draftOrTemplate;
    template = isTemplate(originalOrTemplate) ? originalOrTemplate : undefined;
    original = isOriginal(bodyOrOriginal)
      ? bodyOrOriginal
      : isOriginal(originalOrTemplate)
        ? originalOrTemplate
        : undefined;
  } else if (typeof draftOrTemplate === "string") {
    draft = { type, body: draftOrTemplate, title: "" };
    template = isTemplate(originalOrTemplate) ? originalOrTemplate : undefined;
    original = isOriginal(bodyOrOriginal)
      ? bodyOrOriginal
      : isOriginal(originalOrTemplate)
        ? originalOrTemplate
        : undefined;
  } else {
    template = isTemplate(draftOrTemplate)
      ? draftOrTemplate
      : isTemplate(originalOrTemplate)
        ? originalOrTemplate
        : undefined;
    original = isOriginal(bodyOrOriginal)
      ? bodyOrOriginal
      : isOriginal(originalOrTemplate)
        ? originalOrTemplate
        : isOriginal(draftOrTemplate)
          ? draftOrTemplate
          : undefined;
    if (typeof bodyOrOriginal === "string") draft = { type, body: bodyOrOriginal, title: "" };
  }
  return (
    provenanceReservation(provenance) +
    piSpecReservation(
      type,
      draft?.body,
      draft?.title ?? "",
      original ? { id: original.id, sha256: original.sha256 } : undefined,
      draft?.reservationCriteria,
      draft?.reservationUseRawCandidates === true ? false : undefined,
    ) +
    templateReservation(template) +
    originalReservation(original)
  );
}

export function phase3Draft(args: Phase3Args): Phase3Outcome {
  const openQuestions: string[] = [];
  const outOfScope: string[] = [];
  const draftAt = (b: RenderBudget) =>
    draftSpec(
      args.type,
      args.descriptor,
      args.findings,
      args.inventoryContext,
      openQuestions,
      outOfScope,
      args.depth,
      args.directives,
      [],
      undefined,
      b,
      args.title,
    );
  // Render stage 0 once, before the fitter's stage loop. The reservation also
  // includes the surviving AC candidates at both budget widths, so compaction
  // cannot expose an unreserved criterion. No second draft or spec render is
  // needed, and the dropped-render holder stays on this same render.
  const first = draftAt(RENDER_BUDGETS[0] as RenderBudget);
  const excluded = args.type === "epic" || args.type === "spike";
  const survivors = excluded ? [] : reservationFindings(args);
  // Only angle items and finding prose can change fence state between budgets.
  const fenceRisk =
    !excluded &&
    hasClippableFenceInDraft(
      survivors.flatMap((finding) => finding.toolUses),
      reservationProse(survivors),
      RENDER_BUDGETS[1] as RenderBudget,
    );
  const fenceCache = new Map<string, boolean>();
  const fencePossible = (heading?: string): boolean => {
    const key = heading ?? "";
    const cached = fenceCache.get(key);
    if (cached !== undefined) return cached;
    const value = !excluded && hasClippableFence(first.body, heading);
    fenceCache.set(key, value);
    return value;
  };
  const possible = excluded
    ? []
    : RENDER_BUDGETS.reduce<string[]>(
        (all, budget) =>
          mergeReservationBullets(
            all,
            possibleReservationCriteria(
              args,
              survivors,
              budget,
              fencePossible,
              fenceRisk,
              first.body,
            ),
          ),
        [],
      );
  const draft: PiSpecDraft = {
    type: args.type,
    body: first.body,
    title: first.title,
    reservationCriteria: additionalReservationBullets(criteriaBullets(first.body), possible),
    reservationUseRawCandidates: true,
  };
  const reservation = codeAppendReservation(
    args.provenance,
    args.type,
    draft,
    args.template,
    args.original,
  );
  const specReservation =
    reservation -
    provenanceReservation(args.provenance) -
    templateReservation(args.template) -
    originalReservation(args.original);
  const fitted = fitDraftToBudget(draftAt, reservation, first);
  if ("tooLarge" in fitted) {
    trace(`plan-driver: body too large even after compaction (${fitted.size} chars) — halting`);
    return {
      halt: haltResult({
        type: args.type,
        title: planTitle(args.descriptor, args.type, args.title),
        spec: `(spec not rendered — the drafted body is ${fitted.size} chars even after compaction; the forge caps issue bodies at ${FORGE_BODY_MAX})\n\nPer-section sizes: ${fitted.breakdown}\n\nTrim the dominant section's source (usually the context param) and re-run start_plan_driver.`,
        priorContext: args.priorContext,
        failure: {
          reason: "body-too-large",
          detail: `the drafted body is ${fitted.size} chars after maximum compaction; the forge caps bodies at ${FORGE_BODY_MAX}. Per-section sizes: ${fitted.breakdown}`,
        },
        failedAngles: args.failedAngles,
        timings: args.timings(),
        childDurations: args.childDurations,
      }),
    };
  }
  return {
    ...fitted.result,
    chosenBudget: fitted.budget,
    specReservation,
    compacted: fitted.compacted,
    openQuestions,
    outOfScope,
  };
}
