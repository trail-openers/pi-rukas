/** Claimed dry-run verification, including the /plan public-text re-scrub. */
import { haltResult } from "./plan-driver-halt.ts";
import type { ClaimedDryRun } from "./plan-filing-claim.ts";
import { claimFileableDryRun } from "./plan-filing-claim.ts";
import { type CacheInputs, entryFile, readEntryAt } from "./plan-investigation-cache.ts";
import {
  HOME_PATH_REFUSAL_SPEC,
  HOME_PATH_REFUSAL_TITLE,
  type PlanPublicTextInput,
  hasPlanPublicHomePath,
  homePathInPublicTextFailure,
  scrubPlanText,
} from "./plan-public-text.ts";
import type { PlanPhaseTiming, PlanResult } from "./plan-types.ts";
import { validateFinalSpec } from "./plan-validate.ts";
import { trace } from "./trace.ts";

export type VerbatimClaim =
  | { claimed: ClaimedDryRun; title: string; body: string }
  | { homePath: true }
  | undefined;

/** Claim, fold cached bytes, and re-run the final checks before any forge call. */
export async function claimVerbatimForFiling(
  cacheDir: string,
  inputs: CacheInputs,
  digest: string,
  hygiene: PlanPublicTextInput = {},
): Promise<VerbatimClaim> {
  // The call's own labels, provenance and original request are not rewritten by
  // a verbatim confirm. Reject them before claiming or hashing a cached entry;
  // cached values are checked before the claim too, so bad provenance cannot
  // become a digest miss and a fresh drafting pass; they are checked again below.
  if (hasPlanPublicHomePath("", "", hygiene)) return { homePath: true };
  let claimed: ClaimedDryRun | undefined;
  try {
    const cached = await readEntryAt(entryFile(cacheDir, inputs));
    if (
      cached &&
      hasPlanPublicHomePath("", "", {
        ...hygiene,
        labels: cached.reviewed.labels,
        provenance: cached.reviewed.provenance,
      })
    ) {
      return { homePath: true };
    }
    claimed = await claimFileableDryRun(cacheDir, inputs, { digest, publicText: hygiene });
    if (!claimed) return undefined;
    const opts: PlanPublicTextInput = {
      ...hygiene,
      labels: claimed.reviewed.labels,
      provenance: claimed.reviewed.provenance,
    };
    const folded = scrubPlanText(claimed.reviewed.title, claimed.reviewed.spec, opts);
    if (folded.residual || hasPlanPublicHomePath(folded.title, folded.body, opts)) {
      await claimed.release().catch(() => undefined);
      return { homePath: true };
    }
    if (folded.title !== claimed.reviewed.title || folded.body !== claimed.reviewed.spec) {
      // The digest authorised the cached bytes, not different bytes produced by
      // this pass. A home spelling that needs folding is a policy refusal;
      // other rewrites are a miss so the normal held-for-review path handles them.
      await claimed.release().catch(() => undefined);
      if (hasPlanPublicHomePath(claimed.reviewed.title, claimed.reviewed.spec, opts)) {
        return { homePath: true };
      }
      return undefined;
    }
    const check = validateFinalSpec(
      folded.title,
      folded.body,
      inputs.context,
      inputs.original,
      opts,
    );
    if (check.ok) return { claimed, title: folded.title, body: folded.body };
    trace(
      `plan-confirm: verbatim filing refused — running the full pipeline (${check.problems.join("; ")})`,
    );
  } catch (err) {
    trace(
      `plan-confirm: cached dry run unusable for verbatim filing — treated as a miss (${(err as Error).message})`,
    );
  }
  await claimed?.release().catch(() => undefined);
  return undefined;
}

/** A safe, path-free policy-skip result for a residual cached/shown home spelling. */
export function homePathRefusal(
  inputs: CacheInputs,
  finishTimings: () => PlanPhaseTiming[],
): PlanResult {
  return haltResult({
    type: inputs.type,
    title: HOME_PATH_REFUSAL_TITLE,
    spec: HOME_PATH_REFUSAL_SPEC,
    priorContext: [],
    failure: homePathInPublicTextFailure(),
    timings: finishTimings(),
  });
}
