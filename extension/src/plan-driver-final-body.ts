import type { PlanChildDuration } from "./plan-child-timing.ts";
import { haltResult } from "./plan-driver-halt.ts";
import { finalDraftBody } from "./plan-gap-disclosure.ts";
import type { DuplicateRisk } from "./plan-investigate.ts";
import { PlanProseRefused } from "./plan-template.ts";
import type {
  PlanDriverInput,
  PlanGap,
  PlanPhaseTiming,
  PlanResult,
  PlanType,
} from "./plan-types.ts";
import {
  type PlanTextHygiene,
  homePathPublicTextFailure,
  preparePlanText,
} from "./plan-validate.ts";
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
export interface AssembleFinalBodyArgs {
  body: string;
  residual: PlanGap[];
  openPoints: PlanGap[];
  baseFallback: string | undefined;
  images: IssueImage[];
  provenance: PlanDriverInput["provenance"];
  duplicate: {
    risk: DuplicateRisk | undefined;
    sourceIssue: number | undefined;
  };
  piSpec: { type: PlanType; title: string };
  /** The caller's layout (`plan --template`); absent = the default. */
  template: PlanDriverInput["template"];
  /** The person's request kept verbatim (`plan --original`); absent = none. */
  original: PlanDriverInput["original"];
  /** The final title, scrubbed together with the body at this one assembly seam. */
  title?: string;
  labels?: readonly string[];
  hygiene?: PlanTextHygiene;
}

export type AssembledFinalBody =
  | string
  | { refused: string }
  | { homePathRefused: true }
  | { body: string; title: string };

/** With a title, the assembly returns the one scrubbed title/body pair. */
export function assembleFinalBody(
  args: AssembleFinalBodyArgs & { title: string },
): Exclude<AssembledFinalBody, string>;
export function assembleFinalBody(args: AssembleFinalBodyArgs): AssembledFinalBody;
export function assembleFinalBody(args: AssembleFinalBodyArgs): AssembledFinalBody {
  const hygiene = args.hygiene
    ? {
        ...args.hygiene,
        labels: args.labels ?? args.hygiene.labels,
        provenance: args.provenance ?? args.hygiene.provenance,
        original: args.original ?? args.hygiene.original,
      }
    : undefined;
  let title = args.title ?? args.piSpec.title;
  let body = args.body;
  const provenance = args.provenance ?? args.hygiene?.provenance;
  if (hygiene) {
    const prepared = preparePlanText(title, body, hygiene);
    if (prepared.refused) return { homePathRefused: true };
    title = prepared.title;
    body = prepared.body;
  }
  try {
    const assembled = finalDraftBody(
      body,
      args.residual,
      args.openPoints,
      args.baseFallback,
      args.images,
      provenance,
      args.duplicate,
      { ...args.piSpec, title },
      args.template,
      args.original,
    );
    if (hygiene) {
      const prepared = preparePlanText(title, assembled, hygiene);
      if (prepared.refused) return { homePathRefused: true };
      return args.title === undefined
        ? prepared.body
        : { body: prepared.body, title: prepared.title };
    }
    return args.title === undefined ? assembled : { body: assembled, title };
  } catch (err) {
    if (err instanceof PlanProseRefused) return { refused: err.message };
    throw err;
  }
}

export interface FinalPlanBodyContext {
  type: PlanType;
  priorContext: { source: string; fact: string }[];
  timings: PlanPhaseTiming[];
  angleDisclosure: {
    failedAngles?: PlanResult["failedAngles"];
    degradedAngles?: PlanResult["degradedAngles"];
  };
  childDurations?: PlanChildDuration[];
}

/** Assemble and, when necessary, turn a prose/home-path refusal into its result. */
export function assembleFinalPlanBody(
  args: AssembleFinalBodyArgs & { title: string } & FinalPlanBodyContext,
): { body: string; title: string } | { result: PlanResult } {
  const assembled = assembleFinalBody(args);
  if ("refused" in assembled) {
    return {
      result: proseRefusedHalt(
        assembled.refused,
        args.type,
        args.title,
        args.priorContext,
        args.timings,
        args.angleDisclosure,
        args.childDurations,
      ),
    };
  }
  if ("homePathRefused" in assembled) {
    return {
      result: haltResult({
        type: args.type,
        title: "plan not filed",
        priorContext: [],
        timings: args.timings,
        spec: "(not filed — home path in public text)",
        failure: homePathPublicTextFailure(),
        childDurations: args.childDurations,
      }),
    };
  }
  return { body: assembled.body, title: assembled.title };
}

/** The halt for a plan whose prose was refused (a fence, a block count, a read-back): nothing filed, the reason named. */
export function proseRefusedHalt(
  refused: string,
  type: PlanType,
  title: string,
  priorContext: { source: string; fact: string }[],
  timings: PlanPhaseTiming[],
  disclosure?: {
    failedAngles?: { name: string; detail: string }[];
    degradedAngles?: PlanResult["degradedAngles"];
  },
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
    ...disclosure,
  });
}
