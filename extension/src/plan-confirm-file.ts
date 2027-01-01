/** The forge and claim halves of verbatim /plan confirmation. */
import { buildPlanResult } from "./plan-driver-halt.ts";
import { type ClaimedDryRun, claimFileableDryRun, reviewedDigestOf } from "./plan-filing-claim.ts";
import type { FilingFailure } from "./plan-filing.ts";
import { fileIssue, getPlanForge, planForgeFor } from "./plan-filing.ts";
import { type CacheInputs, entryFile, readEntryAt } from "./plan-investigation-cache.ts";
import type { PlanPhaseTiming, PlanResult } from "./plan-types.ts";
import {
  HOME_PATH_PUBLIC_TEXT_DETAIL,
  homePathPublicTextFailure,
  piSpecReadBackStable,
  validateFinalSpec,
} from "./plan-validate.ts";
import { type PlanPublicTextOptions, scrubPlanPublicText } from "./public-hygiene-normalise.ts";
import { trace } from "./trace.ts";

/**
 * Claim a matching entry AND check it, failing closed: any exception while the
 * entry is claimed or checked is a miss (traced), and a claim that did not pass
 * the final-spec checks is put back. Only the forge call (fileClaimed) may throw
 * out of the verbatim path.
 */
interface ClaimRefusal {
  failure: FilingFailure;
}

export type ClaimOutcome =
  | { claimed: ClaimedDryRun; refusal?: undefined }
  | { claimed?: undefined; refusal: ClaimRefusal };

export async function claimVerbatim(
  cacheDir: string,
  inputs: CacheInputs,
  digest: string,
  hygiene: PlanPublicTextOptions,
): Promise<ClaimOutcome | undefined> {
  const existing = await readEntryAt(entryFile(cacheDir, inputs));
  if (existing?.reviewed) {
    const title = scrubPlanPublicText(existing.reviewed.title, hygiene).text;
    const spec = scrubPlanPublicText(existing.reviewed.spec, hygiene).text;
    const provenance = existing.reviewed.provenance
      ? {
          ...existing.reviewed.provenance,
          line: scrubPlanPublicText(existing.reviewed.provenance.line, hygiene).text,
        }
      : undefined;
    const failure = homePathPublicTextFailure(
      title,
      spec,
      existing.reviewed.labels,
      provenance,
      hygiene,
    );
    if (failure) return { refusal: { failure } };
  }
  let claimed: ClaimedDryRun | undefined;
  try {
    claimed = await claimFileableDryRun(cacheDir, inputs, { digest });
    if (!claimed) return undefined;
    const title = scrubPlanPublicText(claimed.reviewed.title, hygiene).text;
    const spec = scrubPlanPublicText(claimed.reviewed.spec, hygiene).text;
    const provenance = claimed.reviewed.provenance
      ? {
          ...claimed.reviewed.provenance,
          line: scrubPlanPublicText(claimed.reviewed.provenance.line, hygiene).text,
        }
      : undefined;
    const reviewed = { ...claimed.reviewed, title, spec, ...(provenance ? { provenance } : {}) };
    const homeFailure = homePathPublicTextFailure(
      title,
      spec,
      reviewed.labels,
      reviewed.provenance,
      hygiene,
    );
    if (homeFailure) {
      await claimed.release().catch(() => undefined);
      return { refusal: { failure: homeFailure } };
    }
    // The digest authorized the cached bytes. If the scrub changed any of them,
    // those bytes were not what the operator reviewed; do not file a new contract
    // under the old digest. This also preserves the placer's pi-spec read-back.
    const authorizedDigest = reviewedDigestOf(title, spec, {
      labels: reviewed.labels,
      provenance: reviewed.provenance,
      target: reviewed.target,
      template: reviewed.template,
      original: reviewed.original,
    });
    if (!piSpecReadBackStable(claimed.reviewed.spec, spec) || authorizedDigest !== digest) {
      await claimed.release().catch(() => undefined);
      return undefined;
    }
    const check = validateFinalSpec(title, spec, inputs.context, inputs.original, {
      hygiene,
      labels: reviewed.labels,
      provenance: reviewed.provenance,
    });
    if (check.ok) return { claimed: { ...claimed, reviewed } };
    if (check.reason === "home-path-in-public-text") {
      await claimed.release().catch(() => undefined);
      return {
        refusal: {
          failure: { reason: check.reason, detail: HOME_PATH_PUBLIC_TEXT_DETAIL },
        },
      };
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

/** File a claimed entry's reviewed bytes; a failed forge call keeps the entry. */
export async function fileClaimed(
  claimed: ClaimedDryRun,
  inputs: CacheInputs,
  repoRoot: string,
  finishTimings: () => PlanPhaseTiming[],
  /**
   * #1854: this call's canonical target identity, so the steer for the one run
   * that mints the issue names the destination. Verbatim filing builds its result
   * directly (no re-draft to report on), so without this the field is absent and
   * `renderPlanResult` emits no `TARGET REPOSITORY` section — the dry run for the
   * same spec showed one, and the run that actually filed does not.
   */
  currentTarget?: string,
  keptTitle?: string,
): Promise<PlanResult> {
  const { title, spec, priorContext, failedAngles } = claimed.reviewed;
  // #1377: the reviewed entry's OWN labels and provenance — the bytes the
  // operator saw, which the digest just proved match. The call's own inputs are
  // never consulted here (that is what makes it verbatim), and the label check
  // does not re-run: the dry run already refused to call these fileable unless
  // every label existed.
  const labels = claimed.reviewed.labels ?? [];
  // #1377: the forge is resolved ONCE and the same adapter files — the label
  // gate does not re-run here (the dry run already refused to call these
  // fileable unless every label existed), but a filing that resolved its forge
  // per call would pay the detection read again for no benefit.
  const forge = (await (getPlanForge() ?? (() => planForgeFor(repoRoot)))()) ?? undefined;
  // A throw from the forge releases the claim before propagating.
  const {
    url,
    number: issueNumber,
    failure,
    keptSpec,
  } = await fileIssue(
    repoRoot,
    title,
    spec,
    () => Promise.resolve(forge),
    { labels, keptTitle },
    inputs.descriptor,
  ).catch(async (err: unknown) => {
    await claimed.release();
    throw err;
  });
  // Consume only once the forge answered: a failed filing keeps the entry.
  if (url) await claimed.commit(url);
  else await claimed.release();
  return buildPlanResult({
    type: inputs.type,
    title,
    spec,
    // Absent for a session-repo run, exactly as in the final result: an omitted
    // input keeps the pre-#1854 report bytes.
    ...(currentTarget ? { targetRepository: currentTarget } : {}),
    gaps: claimed.gaps,
    priorContext,
    issueUrl: url,
    issueNumber,
    filingFailure: failure,
    failedAngles,
    filedFromDryRun: url ? { ageMs: claimed.ageMs } : undefined,
    // #2940: the kept-spec path is the report's pointer to the bytes on disk.
    keptSpec,
    timings: finishTimings(),
    childDurations: claimed.childDurations,
  });
}
