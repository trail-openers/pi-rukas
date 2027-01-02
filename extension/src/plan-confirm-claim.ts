import { type ClaimedDryRun, claimFileableDryRun } from "./plan-filing-claim.ts";
import type { CacheInputs, ReviewedDryRun } from "./plan-investigation-cache.ts";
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
  let homeRefused = false;
  const prepare = (reviewed: ReviewedDryRun) => {
    const filingHygiene: PlanTextHygiene = {
      ...hygiene,
      labels: reviewed.labels ?? hygiene?.labels,
      provenance: reviewed.provenance ?? hygiene?.provenance,
    };
    const prepared = preparePlanText(reviewed.title, reviewed.spec, filingHygiene);
    if (prepared.refused) {
      homeRefused = true;
      return undefined;
    }
    return { title: prepared.title, spec: prepared.body };
  };
  try {
    // The digest covers the scrubbed filing bytes, not the cached raw bytes. A
    // raw cached plan therefore cannot be filed under its old raw digest.
    claimed = await claimFileableDryRun(cacheDir, inputs, { digest, prepare });
    if (!claimed) return homeRefused ? "home-path-in-public-text" : undefined;
    const prepared = prepare(claimed.reviewed);
    if (!prepared) {
      await claimed.release().catch(() => undefined);
      return "home-path-in-public-text";
    }
    const filingHygiene: PlanTextHygiene = {
      ...hygiene,
      labels: claimed.reviewed.labels ?? hygiene?.labels,
      provenance: claimed.reviewed.provenance ?? hygiene?.provenance,
    };
    const check = validateFinalSpec(
      prepared.title,
      prepared.spec,
      inputs.context,
      inputs.original,
      filingHygiene,
    );
    if (check.ok) {
      claimed.reviewed = {
        ...claimed.reviewed,
        title: prepared.title,
        spec: prepared.spec,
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
