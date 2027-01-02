import { type ClaimedDryRun, claimFileableDryRun } from "./plan-filing-claim.ts";
import type { CacheInputs } from "./plan-investigation-cache.ts";
import { type PlanTextHygiene, preparePlanText, validateFinalSpec } from "./plan-validate.ts";
import { trace } from "./trace.ts";

/**
 * Claim a matching entry AND check it, failing closed: any exception while the
 * entry is claimed or checked is a miss (traced), and a claim that did not pass
 * the final-spec checks is put back. Only the forge call (fileClaimed) may throw
 * out of the verbatim path.
 */
export async function claimVerbatim(
  cacheDir: string,
  inputs: CacheInputs,
  digest: string,
  hygiene?: PlanTextHygiene,
): Promise<ClaimedDryRun | "home-path-in-public-text" | undefined> {
  let claimed: ClaimedDryRun | undefined;
  try {
    claimed = await claimFileableDryRun(cacheDir, inputs, { digest });
    if (!claimed) return undefined;
    const filingHygiene: PlanTextHygiene = {
      ...hygiene,
      labels: claimed.reviewed.labels ?? hygiene?.labels,
      provenance: claimed.reviewed.provenance ?? hygiene?.provenance,
    };
    const prepared = preparePlanText(claimed.reviewed.title, claimed.reviewed.spec, filingHygiene);
    if (prepared.refused) {
      await claimed.release().catch(() => undefined);
      return "home-path-in-public-text";
    }
    const check = validateFinalSpec(
      prepared.title,
      prepared.body,
      inputs.context,
      inputs.original,
      filingHygiene,
    );
    if (check.ok) {
      claimed.reviewed = {
        ...claimed.reviewed,
        title: prepared.title,
        spec: prepared.body,
      };
      return claimed;
    }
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
