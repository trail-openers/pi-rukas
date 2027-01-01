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
import type { AngleFindings } from "./plan-draft.ts";
import { draftSpec, itemsByKind } from "./plan-draft.ts";
import { haltResult } from "./plan-driver-halt.ts";
import { type PlanOriginal, originalReservation } from "./plan-original.ts";
import { criteriaBulletsFromItem } from "./plan-pi-spec-descriptor.ts";
import { type PiSpecDraft, piSpecReservation } from "./plan-pi-spec.ts";
import { type PlanProvenance, provenanceReservation } from "./plan-provenance.ts";
import { type PlanTemplate, templateReservation } from "./plan-template.ts";
import type { PlanPhaseTiming, PlanResult, PlanType } from "./plan-types.ts";
import { planTitle } from "./plan-types.ts";
import type { OperatorOmission, RenderBudget } from "./plan-validate.ts";
import {
  FORGE_BODY_MAX,
  RENDER_BUDGETS,
  clipItem,
  fitDraftToBudget,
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
  /** The pi-spec-only part of `codeAppendReservation`, for the final placement guard. */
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
 * The block's reservation is derived once from the first drafted body's criteria
 * and problem, plus the width of the omission line. It is an upper bound on the
 * placer's append, not a second render: the earlier measured version made a third
 * `draftSpec` call per run and computed on a render the fitter had thrown away
 * (#1383).
 */
export function codeAppendReservation(
  provenance: PlanProvenance | undefined,
  type: PlanType,
  draft: PiSpecDraft,
  template?: PlanTemplate,
  original?: PlanOriginal,
): number {
  return (
    provenanceReservation(provenance) +
    piSpecReservation(
      type,
      draft.body,
      draft.title,
      original ? { id: original.id, sha256: original.sha256 } : undefined,
      draft.reservationCriteria,
    ) +
    templateReservation(template) +
    originalReservation(original)
  );
}

/** AC bullet texts that either budget render can retain. */
function possibleReservationCriteria(args: Phase3Args): string[] {
  const operator = operatorAcSource(args.directives);
  const items = itemsByKind(args.findings, "acceptance-criterion");
  // With operator ACs, draftSpec moves angle ACs to Suggested additional
  // criteria. Only an embedded AC heading can make one readable as AC after a
  // fence changes; plain suggested items are not reservation input.
  const relevant =
    operator.length > 0
      ? items.filter((item) => /^## Acceptance criteria/m.test(item.text))
      : items;
  const angle = relevant.flatMap((item) =>
    RENDER_BUDGETS.map((budget) => clipItem(item.text, budget.itemClipChars)),
  );
  return [...operator, ...angle].flatMap(criteriaBulletsFromItem);
}

export function phase3Draft(args: Phase3Args): Phase3Outcome {
  const openQuestions: string[] = [];
  const outOfScope: string[] = [];
  const render = (b: RenderBudget) =>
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
  // Render stage 0 once, outside the fitter's stage loop. Caching it keeps the
  // dropped-render holder on the same render the fitter would have produced and
  // adds no draftSpec call; the reservation is derived from this body once.
  const stage0 = RENDER_BUDGETS[0] as RenderBudget;
  const first = render(stage0);
  const reservation = codeAppendReservation(
    args.provenance,
    args.type,
    {
      type: args.type,
      body: first.body,
      title: first.title,
      reservationCriteria: possibleReservationCriteria(args),
    },
    args.template,
    args.original,
  );
  const specReservation =
    reservation -
    provenanceReservation(args.provenance) -
    templateReservation(args.template) -
    originalReservation(args.original);
  const fitted = fitDraftToBudget((b) => (b === stage0 ? first : render(b)), reservation);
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
