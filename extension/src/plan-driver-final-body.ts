import type { PlanChildDuration } from "./plan-child-timing.ts";
import { haltResult } from "./plan-driver-halt.ts";
import { finalDraftBody } from "./plan-gap-disclosure.ts";
import type { DuplicateRisk } from "./plan-investigate.ts";
import { scrubPlanProvenance, scrubPlanText } from "./plan-public-text.ts";
import type { PlanPublicTextInput } from "./plan-public-text.ts";
import { PlanProseRefused } from "./plan-template.ts";
import type {
  PlanDriverInput,
  PlanGap,
  PlanPhaseTiming,
  PlanResult,
  PlanType,
} from "./plan-types.ts";
import type { IssueImage } from "./work-driver-issue-images.ts";

/**
 * The driver's one call into `finalDraftBody`, spelled out here so the driver
 * keeps its orchestration and this file owns the argument order (#1883: the
 * ticket TYPE and the filed TITLE are the last two inputs, and both are what the
 * `pi-spec v1` block is derived from — a call site that passes neither files the
 * pre-#1883 body, which is the safe direction).
 *
 * A caller's template whose prose leaves a fence open comes back as
 * `{ refused }` (plan-template.ts), never as a body: the driver halts on it.
 */
export interface AssembledFinalBody {
  body: string;
  title: string;
  residual: boolean;
}

interface AssembleFinalBodyArgs {
  body: string;
  /** The filed title, scrubbed alongside the body at this one assembly point. */
  title?: string;
  /** Labels are never rewritten; a home spelling in one is a refusal instead. */
  labels?: readonly string[];
  residual: PlanGap[];
  openPoints: PlanGap[];
  baseFallback: string | undefined;
  images: IssueImage[];
  provenance: PlanDriverInput["provenance"];
  duplicate: { risk: DuplicateRisk | undefined; sourceIssue: number | undefined };
  piSpec: { type: PlanType; title: string };
  /** The caller's layout (`plan --template`); absent = the default. */
  template: PlanDriverInput["template"];
  /** The person's request kept verbatim (`plan --original`); absent = none. */
  original: PlanDriverInput["original"];
}

export function assembleFinalBody(
  args: AssembleFinalBodyArgs & PlanPublicTextInput & { title: string },
): AssembledFinalBody | { refused: string };
export function assembleFinalBody(
  args: AssembleFinalBodyArgs & PlanPublicTextInput,
): string | { refused: string };
export function assembleFinalBody(
  args: AssembleFinalBodyArgs & PlanPublicTextInput,
): AssembledFinalBody | string | { refused: string } {
  try {
    const prepared = scrubPlanText(args.title ?? args.piSpec.title, args.body, args);
    const renderedProvenance = scrubPlanProvenance(args.provenance, args);
    const scrubGap = (gap: PlanGap): PlanGap => ({
      ...gap,
      description: scrubPlanText("", gap.description, args).body,
      resolution: scrubPlanText("", gap.resolution, args).body,
    });
    const rendered = finalDraftBody(
      prepared.body,
      args.residual.map(scrubGap),
      args.openPoints.map(scrubGap),
      args.baseFallback,
      args.images,
      renderedProvenance,
      args.duplicate,
      { ...args.piSpec, title: prepared.title },
      args.template,
      args.original,
    );
    const scrubbed = scrubPlanText(prepared.title, rendered, args);
    return args.title === undefined ? scrubbed.body : scrubbed;
  } catch (err) {
    if (err instanceof PlanProseRefused) return { refused: err.message };
    throw err;
  }
}

/** The halt for a plan whose prose was refused (a fence, a block count, a read-back): nothing filed, the reason named. */
export function proseRefusedHalt(
  refused: string,
  type: PlanType,
  title: string,
  priorContext: { source: string; fact: string }[],
  timings: PlanPhaseTiming[],
  childDurations?: PlanChildDuration[],
): PlanResult {
  return haltResult({
    type,
    title,
    priorContext,
    timings,
    spec: `(spec not filed — ${refused})\n\nThe plan's prose was refused for the reason above, and nothing was filed. Re-run start_plan_driver to draft it again.`,
    failure: { reason: "draft-invalid", detail: refused },
    childDurations,
  });
}
