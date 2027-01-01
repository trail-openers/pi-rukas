/** Shared /plan public-text scrub and fail-closed refusal vocabulary. */
import { resolvePlanGitCommonDir } from "./plan-git-common.ts";
import type { PlanGitState } from "./plan-investigation-cache.ts";
import type { PlanProvenance } from "./plan-provenance.ts";
import { markerLineOf } from "./plan-provenance.ts";
import type { PlanDriverInput } from "./plan-types.ts";
import {
  type PlanPublicTextOptions,
  planPublicTextHasHomePath,
  scrubPlanPublicText,
} from "./public-hygiene-normalise.ts";

/** Derive one run's fold inputs, including the actual git common dir. */
export async function planPublicTextForRun(
  repoRoot: string,
  git: PlanGitState | undefined,
  opts: { gitCommonDir?: string; homeDir?: string; realpath?: (dir: string) => string },
  input: PlanDriverInput,
): Promise<PlanPublicTextInput> {
  return {
    repoRoot,
    gitCommonDir: opts.gitCommonDir ?? git?.commonDir ?? (await resolvePlanGitCommonDir(repoRoot)),
    ...(opts.homeDir !== undefined ? { homeDir: opts.homeDir } : {}),
    ...(opts.realpath !== undefined ? { realpath: opts.realpath } : {}),
    labels: input.labels,
    provenance: input.provenance,
    originalText: input.original?.text,
  };
}

/** Check caller-owned metadata before a dry run can drop its previous cache entry. */
export function planPublicTextInputHasHomePath(
  repoRoot: string,
  opts: PlanPublicTextOptions,
  input: PlanDriverInput,
): boolean {
  if (
    input.labels === undefined &&
    input.provenance === undefined &&
    input.original === undefined
  ) {
    return false;
  }
  return hasPlanPublicHomePath("", "", {
    repoRoot,
    ...opts,
    labels: input.labels,
    provenance: input.provenance,
    originalText: input.original?.text,
  });
}

export interface PlanPublicTextInput extends PlanPublicTextOptions {
  labels?: readonly string[];
  provenance?: PlanProvenance;
  /** Original-request text is hash-bound; any fold of it is a policy refusal. */
  originalText?: string;
}

export interface ScrubbedPlanText {
  title: string;
  body: string;
  residual: boolean;
}

/** Scrub title and body together; labels and provenance values are never rewritten. */
export function scrubPlanText(
  title: string,
  body: string,
  opts: PlanPublicTextInput = {},
): ScrubbedPlanText {
  const foldedTitle = scrubPlanPublicText(title, opts);
  const foldedBody = scrubPlanPublicText(body, opts);
  const provenanceResidual =
    opts.provenance !== undefined && planPublicTextHasHomePath(markerLineOf(opts.provenance), opts);
  const labelsResidual = (opts.labels ?? []).some((label) =>
    planPublicTextHasHomePath(label, opts),
  );
  const originalFold =
    opts.originalText === undefined ? undefined : scrubPlanPublicText(opts.originalText, opts);
  const originalResidual =
    originalFold !== undefined && (originalFold.rewritten || originalFold.residual);
  return {
    title: foldedTitle.text,
    body: foldedBody.text,
    residual:
      foldedTitle.residual ||
      foldedBody.residual ||
      provenanceResidual ||
      labelsResidual ||
      originalResidual,
  };
}

/** The residual check shared by final validation and every confirm path. */
export function hasPlanPublicHomePath(
  title: string,
  body: string,
  opts: PlanPublicTextInput = {},
): boolean {
  if (planPublicTextHasHomePath(title, opts) || planPublicTextHasHomePath(body, opts)) {
    return true;
  }
  if (opts.provenance && planPublicTextHasHomePath(markerLineOf(opts.provenance), opts)) {
    return true;
  }
  if (
    opts.originalText !== undefined &&
    (planPublicTextHasHomePath(opts.originalText, opts) ||
      scrubPlanPublicText(opts.originalText, opts).rewritten)
  ) {
    return true;
  }
  return (opts.labels ?? []).some((label) => planPublicTextHasHomePath(label, opts));
}

export const HOME_PATH_REFUSAL_TITLE = "plan refused — private home path";
export const HOME_PATH_REFUSAL_SPEC =
  "(spec not filed — a private home-path spelling remains in the public plan text)";

/** A detail that never quotes the matched path. */
export function homePathInPublicTextFailure(): {
  reason: "home-path-in-public-text";
  detail: string;
} {
  return {
    reason: "home-path-in-public-text",
    detail: "a private home-path spelling remains in the plan's public text; nothing was filed",
  };
}
