/**
 * plan-confirm — #1043: an identical confirming call files the REVIEWED dry run.
 *
 * A filing call (dryRun omitted) whose descriptor, context, type and git HEAD
 * match a dry run cached within the expiry, and whose dry run was FILEABLE
 * (no unresolved CRITICAL gap, no gate that failed to run or parse), files the
 * dry run's drafted title and body VERBATIM. The operator reviewed exactly those
 * bytes, so no inventory, investigation, drafting or gap gate runs again, and
 * the result says so ("FILED FROM REVIEWED DRY RUN").
 *
 * What the verbatim path deliberately SKIPS, and why. Skipped: the inventory,
 * the investigation (angles and the LLM duplicate-risk check), drafting and
 * validate-draft, and the LLM gap gate. Re-running them is what let a fresh
 * review block a spec the operator had already reviewed and approved — the
 * dry run's verdict was the review, and a second, different review of the same
 * bytes is noise that can only refuse. What it still RE-CHECKS is cheap and
 * deterministic (validateFinalSpec in plan-validate.ts: the NEVER CLAIM block and
 * the forge's body limit), because those depend on the current call's context
 * and the forge, not on a model's judgement.
 *
 * #1383 scope note: the verbatim path is deliberately NOT cap-aware. It files
 * cached bytes the operator reviewed, so re-running any renderer (including the
 * bounded dropped-section renderer) would file something other than what was
 * approved. An over-limit cached body is therefore refused by `validateFinalSpec`,
 * exactly as before — the operator re-runs `start_plan_driver` to get a bounded
 * draft to review.
 *
 * Anything else — a changed input, a moved HEAD, an expired or malformed entry,
 * or a dry run that was not fileable — is a miss, and the driver runs the normal
 * pipeline (plan-driver.ts). When such a miss carried the reviewedDigest and the
 * pipeline drafts different bytes, it does not file them (#1224, heldForReview):
 * the operator approved the reviewed spec, not whatever a re-run produces.
 * A failed forge call keeps the entry, so a retry can
 * file the same reviewed bytes; a successful filing consumes it, so a repeated
 * identical confirm cannot file a second copy. Working-tree edits made after the
 * dry run are not part of the key and are not re-read: the spec was already
 * drafted and reviewed, and filing it does not depend on the tree.
 */
import { stat as fsStat } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  alreadyFiledResult,
  buildPlanResult,
  haltResult,
  unreadableFiledMarkerResult,
} from "./plan-driver-halt.ts";
export { settlePlanCache } from "./plan-driver-cache.ts";
export type { SettleRun } from "./plan-driver-cache.ts";
import {
  type ClaimedDryRun,
  claimFileableDryRun,
  concurrentFilingOf,
  filedMarkerInfo,
  reviewedDigestOf,
  withFiledMarkerOnCreate,
  writeFiledMarker,
} from "./plan-filing-claim.ts";
import { fileIssue, getPlanForge, planForgeFor } from "./plan-filing.ts";
import {
  type CacheInputs,
  type PlanGitState,
  entryFile,
  investigationCacheKey,
  readEntryAt,
  withinPlanCacheTtl,
} from "./plan-investigation-cache.ts";
import { fileKeptSpec } from "./plan-kept-filing.ts";
import { precheckDescriptor } from "./plan-precheck.ts";
import {
  type PlanDriverInput,
  type PlanPhaseTiming,
  type PlanResult,
  classifyPlanType,
  planTitle,
} from "./plan-types.ts";
import { validateFinalSpec } from "./plan-validate.ts";
import { trace } from "./trace.ts";

/**
 * The verbatim path for one call: a confirm (dryRun omitted) with a cache and
 * git state. A dry run never claims an entry — it is the thing being confirmed —
 * but an already-filed lineage marker answers it directly.
 * `result` is set when the call is answered here; otherwise the caller runs the
 * pipeline, and `missReason` (set only for a confirm that carried a digest) says
 * why the reviewed spec could not be filed verbatim — see heldForReview.
 */
export async function confirmVerbatim(
  git: PlanGitState | undefined,
  inputs: CacheInputs | undefined,
  input: PlanDriverInput,
  repoRoot: string,
  finishTimings: () => PlanPhaseTiming[],
  /** #1854: this call's canonical target identity (absent → the session repo). */
  targetIdentity?: string,
): Promise<{ result?: PlanResult; missReason?: string }> {
  if (git && inputs) {
    let filed: Awaited<ReturnType<typeof filedMarkerInfo>>;
    try {
      filed = await filedMarkerInfo(git.cacheDir, inputs);
    } catch (err) {
      return { result: unreadableFiledMarkerResult(inputs, finishTimings, err) };
    }
    if (filed) {
      return {
        result: alreadyFiledResult(
          inputs,
          filed.url,
          finishTimings,
          input.title,
          targetIdentity,
          filed,
        ),
      };
    }
  }
  if (input.dryRun) return {};
  const pre = precheckDescriptor(
    classifyPlanType(input.descriptor, input.type),
    input.descriptor,
    input.context,
  );
  if (!pre.ok) return {};
  const digest = input.reviewedDigest;
  // #2940 — the kept spec is the rerun's source when NOTHING ELSE can answer it.
  // A filing that died at the create kept its drafted bytes on disk precisely so a
  // confirm of the same descriptor files them instead of paying the 8–50-minute
  // investigation again — which is what the field run's eight refused plans needed.
  //
  // It is consulted in ONE situation: the lineage has NO cache entry, so there is
  // nothing the operator could have confirmed. Every other miss is the cache's own
  // answer and must stay the cache's answer. An entry that EXISTS but is refused
  // (a wrong digest, a hand-edited body, a malformed provenance marker, a
  // NEVER CLAIM phrase, a body over the forge cap) is a `verbatimMissReason` the
  // operator is owed, and filing a kept file there would both bury that reason and
  // — the load-bearing half — file bytes no validator ever admitted under the
  // operator's own digest. A call with no digest is not a rerun of anything, so it
  // never files a kept spec at all: that would post a stale draft nobody asked for.
  const keptWhenCacheAbsent = async (): Promise<PlanResult | undefined> => {
    if (digest === undefined) return undefined;
    if (git && inputs) {
      let entry = false;
      try {
        entry = await entryExists(git.cacheDir, inputs);
      } catch (err) {
        // The cache could not answer the question at all (its directory is gone).
        // That is not the cache REFUSING this confirm — the refusal the operator is
        // owed comes from an entry that exists — so the kept path may answer.
        trace(
          `plan-confirm: the plan cache could not be consulted (${(err as Error).message}) — the kept spec is asked instead`,
        );
      }
      if (entry) return undefined;
    }
    const kept = await fileKeptSpec(
      input,
      repoRoot,
      finishTimings,
      targetIdentity,
      git && inputs ? { cacheDir: git.cacheDir, inputs } : undefined,
    );
    if (kept?.issueUrl && git && inputs) {
      const details =
        kept.filingFailure?.reason === "created-comment-failed"
          ? { failure: kept.filingFailure, keptSpec: kept.keptSpec }
          : undefined;
      await writeFiledMarker(git.cacheDir, inputs, kept.issueUrl, Date.now(), details);
    }
    return kept;
  };
  if (!git || !inputs) {
    if (digest === undefined) return {};
    const kept = await keptWhenCacheAbsent();
    if (kept) return { result: kept };
    return {
      missReason:
        "the plan cache is unavailable (no origin/<default> commit to key on, or caching disabled)",
    };
  }
  const result = await fileReviewedDryRun(
    git.cacheDir,
    inputs,
    repoRoot,
    finishTimings,
    digest,
    // #1854: the repository THIS call targets — what the miss reason compares
    // with the target the entry recorded, and what the filed report names as the
    // destination.
    targetIdentity,
  );
  if (result || digest === undefined) return { result };
  const kept = await keptWhenCacheAbsent();
  if (kept) return { result: kept };
  return { missReason: await verbatimMissReason(git.cacheDir, inputs, digest, targetIdentity) };
}

/**
 * Does this lineage have a cache entry at all? Absence is what opens the kept path.
 *
 * A cache directory that does not exist CANNOT hold this lineage's entry, and saying
 * so without asking is what made the kept arm unreachable in the case it exists for:
 * the field run that needed it had no cache at all, and `readEntryAt` folds "no
 * directory" into the same undefined as "no entry". So the directory is asked first,
 * and a missing one is reported as an unreadable cache — which the caller treats as
 * "this is not a cache question", and the kept spec gets its chance to file.
 */
async function entryExists(cacheDir: string, inputs: CacheInputs): Promise<boolean> {
  const dirPresent = await fsStat(cacheDir)
    .then(() => true)
    .catch(() => false);
  if (!dirPresent) throw new Error(`the plan cache directory ${cacheDir} does not exist`);
  return (await readEntryAt(entryFile(cacheDir, inputs))) !== undefined;
}

/**
 * Why a digest-carrying confirm missed, read from the entry as it is now (the
 * pipeline has not yet overwritten it). Operator-facing; first failing check wins.
 */
async function verbatimMissReason(
  cacheDir: string,
  inputs: CacheInputs,
  digest: string,
  currentTarget?: string,
): Promise<string> {
  const entry = await readEntryAt(entryFile(cacheDir, inputs));
  if (!entry) {
    return `no reviewed dry run is cached for these inputs in ${cacheDir} (a fresh clone, a removed cache, or a changed descriptor, context, type, source issue, target repository, template or original request)`;
  }
  // #1854: the entry is read here under the CURRENT target's lineage, so a
  // different target normally lands on the "no reviewed dry run" arm above. If
  // the recorded target still disagrees (an entry written before the term
  // existed, or a hand-edited file) say so: the operator is holding a spec whose
  // destination changed, not a spec whose text did, and "THE REVIEWED SPEC
  // CHANGED" would send them to re-read bytes that are identical.
  if ((entry.reviewed.target ?? "") !== (currentTarget ?? "")) {
    return `the reviewed dry run targeted ${
      entry.reviewed.target ?? "the session repository"
    }, not ${currentTarget ?? "the session repository"} — the spec did not change, the destination did`;
  }
  if (entry.key !== investigationCacheKey(inputs))
    return "origin/<default> moved since the dry run";
  const ageMs = Date.now() - entry.createdAt;
  if (!withinPlanCacheTtl(ageMs)) {
    return `the reviewed dry run expired (${Math.round(ageMs / 60_000)} min old; PI_ENSEMBLE_PLAN_CACHE_TTL_MS sets the limit)`;
  }
  if (!entry.reviewed.fileable) return "the dry run was not fileable";
  // #1377: the digest covers the labels and provenance the ENTRY recorded, not
  // the ones this call passed — a confirm that changed either is a digest
  // mismatch, and the reason says so rather than the generic one.
  if (
    reviewedDigestOf(entry.reviewed.title, entry.reviewed.spec, {
      labels: entry.reviewed.labels,
      provenance: entry.reviewed.provenance,
      // #1854: the digest the entry was written with included its target; the
      // comparison must use the same tuple or every confirm mismatches on a
      // cross-repo dry run.
      target: entry.reviewed.target,
      template: entry.reviewed.template,
      original: entry.reviewed.original,
    }) !== digest
  ) {
    return "the reviewedDigest does not match the cached dry run (title, body, labels or provenance changed)";
  }
  return "the cached spec no longer passes the final-spec checks";
}

/**
 * #1224 — a confirm that carried a reviewedDigest but could not file it verbatim
 * ran the full pipeline, which may draft a DIFFERENT spec (a fresh investigation,
 * a fresh gate). Filing that would file bytes the operator never saw, so the run
 * is held: not filed, cached as a dry run, and the result asks again. A re-run
 * that reproduces the reviewed bytes exactly files as before. Undefined = file.
 */
export function heldForReview(
  input: PlanDriverInput,
  missReason: string | undefined,
  title: string,
  spec: string,
  /**
   * #1854: the run's CANONICAL target identity — the term the dry run's digest
   * was built from (plan-driver.ts derives it once, plan-driver-result.ts hashes
   * it). REQUIRED and non-optional so no call site can quietly hash the caller's
   * raw `targetRepository` instead: that is a different string whenever the caller
   * spelled the destination non-canonically, and a comparison of two hashers that
   * disagree on one term holds a run whose bytes the operator did review. A
   * session-repo run passes `undefined` — the same term its dry run hashed.
   */
  targetIdentity: string | undefined,
): { reason: string } | undefined {
  if (input.dryRun || input.reviewedDigest === undefined) return undefined;
  // #1377: the same inputs the dry run hashed — labels and provenance are part
  // of what was reviewed, so a re-draft is compared on all of them.
  if (
    reviewedDigestOf(title, spec, {
      labels: input.labels,
      provenance: input.provenance,
      // #1854: the destination is part of what was reviewed, so a re-draft is
      // compared on it too — the same rule #1377 applies to labels.
      target: targetIdentity,
      template: input.template?.sha256,
      original: input.original?.sha256,
    }) === input.reviewedDigest
  ) {
    return undefined;
  }
  const reason = missReason ?? "the reviewed dry run could not be filed verbatim";
  trace(
    `plan-confirm: confirm held — the re-drafted spec differs from the reviewed one (${reason})`,
  );
  return { reason };
}

/**
 * Claim a matching entry AND check it, failing closed: any exception while the
 * entry is claimed or checked is a miss (traced), and a claim that did not pass
 * the final-spec checks is put back. Only the forge call (fileClaimed) may throw
 * out of the verbatim path.
 */
async function claimVerbatim(
  cacheDir: string,
  inputs: CacheInputs,
  digest: string,
): Promise<ClaimedDryRun | undefined> {
  let claimed: ClaimedDryRun | undefined;
  try {
    claimed = await claimFileableDryRun(cacheDir, inputs, { digest });
    if (!claimed) return undefined;
    const check = validateFinalSpec(
      claimed.reviewed.title,
      claimed.reviewed.spec,
      inputs.context,
      inputs.original,
    );
    if (check.ok) return claimed;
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

/**
 * File the reviewed spec of a matching, fileable dry run. Verbatim filing needs
 * the `reviewedDigest` the dry run reported: without it, when the entry's title +
 * body does not hash to it, or when the final-spec checks now refuse, the entry
 * is left as it was (or put back) and the call is a miss (the caller runs the
 * full pipeline). Undefined on any miss; a concurrent identical confirm is
 * refused rather than re-run.
 */
export async function fileReviewedDryRun(
  cacheDir: string,
  inputs: CacheInputs,
  repoRoot: string,
  finishTimings: () => PlanPhaseTiming[],
  reviewedDigest?: string,
  /**
   * #1854: this call's resolved target identity — for the miss reason, and for
   * the filed report's target section.
   */
  currentTarget?: string,
): Promise<PlanResult | undefined> {
  let filed: Awaited<ReturnType<typeof filedMarkerInfo>>;
  try {
    filed = await filedMarkerInfo(cacheDir, inputs);
  } catch (err) {
    return unreadableFiledMarkerResult(inputs, finishTimings, err);
  }
  if (filed) {
    return alreadyFiledResult(inputs, filed.url, finishTimings, undefined, currentTarget, filed);
  }
  if (reviewedDigest !== undefined) {
    const claimed = await claimVerbatim(cacheDir, inputs, reviewedDigest);
    if (claimed)
      return fileClaimed(claimed, cacheDir, inputs, repoRoot, finishTimings, currentTarget);
  }
  // A miss runs the pipeline. An identical confirm that is already filing (or
  // just filed) must NOT: the pipeline would re-investigate and could file a
  // second issue before the first one is visible to its duplicate check. A marker
  // that appears during this check is answered as already filed below.
  const busy = await concurrentFilingOf(cacheDir, inputs);
  if (busy?.url) {
    return alreadyFiledResult(inputs, busy.url, finishTimings, undefined, currentTarget, busy);
  }
  if (!busy) return undefined;
  const detail =
    "an identical confirm is already filing this dry run — refusing a concurrent second copy; re-call once it has finished";
  return haltResult({
    type: inputs.type,
    title: planTitle(inputs.descriptor, inputs.type),
    spec: `(not filed — ${detail})`,
    priorContext: [],
    failure: { reason: "filing-in-progress", detail },
    timings: finishTimings(),
  });
}

/** File a claimed entry's reviewed bytes; a failed forge call keeps the entry. */
async function fileClaimed(
  claimed: ClaimedDryRun,
  cacheDir: string,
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
  const filingForge = forge ? withFiledMarkerOnCreate(forge, cacheDir, inputs) : undefined;
  // A throw from the forge releases the claim before propagating.
  const {
    url,
    number: issueNumber,
    failure,
    keptSpec,
  } = await fileIssue(repoRoot, title, spec, () => Promise.resolve(filingForge), { labels }).catch(
    async (err: unknown) => {
      await claimed.release();
      throw err;
    },
  );
  // Consume only once the forge answered: a failed filing keeps the entry.
  if (url) {
    const details =
      failure?.reason === "created-comment-failed" ? { failure, keptSpec } : undefined;
    await claimed.commit(url, details);
  } else await claimed.release();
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
  });
}
