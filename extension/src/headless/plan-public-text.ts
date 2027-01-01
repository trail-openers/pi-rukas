/** Prepare shown /plan bytes for a headless confirm without publishing host paths. */
import { gitOutput } from "../plan-base-probe.ts";
import { reviewedDigestOf } from "../plan-filing-claim.ts";
import { type PlanOriginal, planOriginal, scrubPlanOriginal } from "../plan-original.ts";
import type { PlanProvenance } from "../plan-provenance.ts";
import {
  type DraftValidation,
  homePathPublicTextFailure,
  validateFinalSpec,
} from "../plan-validate.ts";
import { scrubPlanPublicText } from "../public-hygiene-normalise.ts";
import type { PlanSession } from "./plan-session.ts";

/** Clean a session original with the same repository facts as the pipeline. */
export async function publicPlanOriginal(
  original: PlanOriginal,
  repoRoot: string,
): Promise<PlanOriginal> {
  const gitCommonDir = await gitOutput(repoRoot, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]).catch(() => undefined);
  return scrubPlanOriginal(
    original,
    (text) => scrubPlanPublicText(text, { repoRoot, gitCommonDir }).text,
  );
}

/** The session's original request, its id minted from the issue or the session; undefined for none. */
export async function publicSessionOriginal(
  s: PlanSession,
  repoRoot: string,
): Promise<PlanOriginal | undefined | { error: string }> {
  if (s.original === undefined) return undefined;
  const original = planOriginal(s.original, { issue: s.sourceIssue, session: s.id });
  return original && !("error" in original) ? publicPlanOriginal(original, repoRoot) : original;
}

export type PreparedShownPlan = {
  title: string;
  spec: string;
  check: DraftValidation;
} & (
  | {
      homeFailure: { reason: "home-path-in-public-text"; detail: string };
      digest?: never;
    }
  | { homeFailure?: undefined; digest: string }
);

export async function prepareShownPlan(args: {
  title: string;
  spec: string;
  repoRoot: string;
  provenance: PlanProvenance;
  context?: string;
  originalSha256?: string;
  templateSha256?: string;
  originalRequestSha256?: string;
}): Promise<PreparedShownPlan> {
  const gitCommonDir = await gitOutput(args.repoRoot, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]).catch(() => undefined);
  const hygiene = { repoRoot: args.repoRoot, gitCommonDir };
  const title = scrubPlanPublicText(args.title, hygiene).text;
  const spec = scrubPlanPublicText(args.spec, hygiene).text;
  const homeFailure = homePathPublicTextFailure(title, spec, undefined, args.provenance, hygiene);
  const check = validateFinalSpec(title, spec, args.context, args.originalSha256, {
    hygiene,
    provenance: args.provenance,
  });
  if (homeFailure) return { title, spec, check, homeFailure };
  const digest = reviewedDigestOf(title, spec, {
    provenance: args.provenance,
    ...(args.templateSha256 ? { template: args.templateSha256 } : {}),
    ...(args.originalRequestSha256 ? { original: args.originalRequestSha256 } : {}),
  });
  return { title, spec, digest, check };
}
