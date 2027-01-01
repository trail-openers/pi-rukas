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
import type { PlanPublicTextOptions } from "./public-hygiene-normalise.ts";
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
export function assembleFinalBody(args: {
  body: string;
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
  hygiene?: PlanPublicTextOptions;
  repoRoot?: string;
  gitCommonDir?: string;
  homeDir?: string;
  realpath?: (dir: string) => string;
}): string | { refused: string } {
  const hygiene =
    args.hygiene ??
    (args.repoRoot || args.gitCommonDir || args.homeDir || args.realpath
      ? {
          repoRoot: args.repoRoot,
          gitCommonDir: args.gitCommonDir,
          homeDir: args.homeDir,
          realpath: args.realpath,
        }
      : undefined);
  try {
    return finalDraftBody(
      args.body,
      args.residual,
      args.openPoints,
      args.baseFallback,
      args.images,
      args.provenance,
      args.duplicate,
      args.piSpec,
      args.template,
      args.original,
      hygiene,
    );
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
