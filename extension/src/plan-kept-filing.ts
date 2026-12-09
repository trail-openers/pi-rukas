/**
 * plan-kept-filing — the confirm that files a KEPT spec, and the claim that keeps
 * that filing to exactly one.
 *
 * Split out of plan-confirm.ts at the 500-line seam (AGENTS.md §12). plan-confirm.ts
 * owns the cache's verbatim path; this module owns the arm the cache cannot answer: a
 * digest-carrying confirm for a filing whose own create failed, whose drafted bytes
 * were kept on disk precisely so a rerun files them without paying the 8–50-minute
 * investigation again.
 *
 * Two rules the first cut of this path lacked, and both live HERE rather than in the
 * caller because they are the two a filing can get wrong on its own:
 *
 *   - **The label gate runs before the create**, exactly as it does on every other
 *     filing pass. A kept spec is filed with the confirm's labels, and a rerun that
 *     skipped the check could create an issue carrying labels the driver refuses.
 *   - **The claim marker is written before the create and its `.filed` twin stays
 *     after it lands**, so neither an in-flight sibling nor a confirm arriving after
 *     the filing can start a create of its own — the pair `concurrentFilingOf` is for
 *     the cache path. A filing that could not write its marker refuses rather than
 *     file unguarded, and a create that failed puts the kept bytes back so the
 *     operator's rerun still has them.
 */
import { stat as fsStat, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildPlanResult, haltResult } from "./plan-driver-halt.ts";
import { type FilingFailure, fileIssue, getPlanForge, planForgeFor } from "./plan-filing.ts";
import {
  CLAIM_PREFIX,
  claimKeptSpec,
  claimName,
  discardKeptArtifact,
  findKeptSpec,
  keptSlug,
  keptSpecDir,
  planRunSuffix,
  writeKeptClaim,
} from "./plan-kept-spec.ts";
import { labelGate } from "./plan-labels.ts";
import {
  type PlanDriverInput,
  type PlanPhaseTiming,
  type PlanResult,
  classifyPlanType,
  planTitle,
} from "./plan-types.ts";
import { trace } from "./trace.ts";

/** How long a kept-spec claim marker refuses a second confirm (see {@link keptClaimInFlight}). */
const RECENT_KEPT_CLAIM_MS = 10 * 60_000;

/**
 * File the kept spec of a filing that failed before it could consume it.
 *
 * Reached only from a confirm, and only where the cache's own verbatim path did not
 * answer: the operator's digest says "file this", and a previous filing of the same
 * descriptor kept its bytes because its own create failed. Filing them is the whole
 * point of keeping them — the rerun files verbatim and pays no investigation, no
 * drafting and no gate. Returns undefined when nothing was kept for this title (the
 * ordinary case), which sends the call to the pipeline exactly as before.
 *
 * The file is CLAIMED, not read ({@link claimKeptSpec}): its bytes belong to the one
 * run that kept them, and a file left on disk would let any later call with the same
 * descriptor file somebody else's draft.
 *
 * The compact transform is NOT applied here — it happens inside `fileIssue`, after
 * either source (cache or kept file) has produced the text, so a kept spec is filed
 * by the same rule a freshly drafted one is.
 */
export async function fileKeptSpec(
  input: PlanDriverInput,
  repoRoot: string,
  finishTimings: () => PlanPhaseTiming[],
  currentTarget?: string,
): Promise<PlanResult | undefined> {
  const title = planTitle(
    input.descriptor,
    classifyPlanType(input.descriptor, input.type),
    input.title,
  );
  const file = await findKeptSpec(repoRoot, title);
  if (file === undefined) return undefined;
  const suffix = planRunSuffix();
  const kept = await claimKeptSpec(file);
  if (kept === undefined) return undefined;
  // The claim is what makes a second confirm of these same bytes refuse: the marker
  // is written BEFORE the create, and the filed marker stays after it lands, so
  // neither an in-flight sibling nor a confirm arriving after the filing can start a
  // create of its own. A filing that could not write its marker refuses rather than
  // filing unguarded — an unguarded filing is the duplicate this is for.
  const claim = await openKeptClaim(repoRoot, suffix, kept.title);
  if (claim === "in-flight") {
    return keptRefusal(
      input,
      finishTimings,
      currentTarget,
      kept,
      "an identical confirm filed this kept spec, or is filing it now — refusing a second copy",
    );
  }
  if (claim === "no-marker") {
    await discardKeptClaim(repoRoot, suffix, kept.title);
    await restoreKeptSpec(file, kept);
    return keptRefusal(
      input,
      finishTimings,
      currentTarget,
      kept,
      "this filing could not write its in-flight marker, so it refused to file a kept spec that a concurrent identical confirm could not see",
    );
  }
  const forge = (await (getPlanForge() ?? (() => planForgeFor(repoRoot)))()) ?? undefined;
  const labels = input.labels ?? [];
  if (forge) {
    const gate = await labelGate(labels, forge);
    if (gate) {
      // Nothing reached the forge, so the bytes go back: this is a policy refusal,
      // not a consumed filing, and the operator fixes the label and confirms again.
      await discardKeptClaim(repoRoot, suffix, kept.title);
      await restoreKeptSpec(file, kept);
      return keptRefusal(input, finishTimings, currentTarget, kept, gate.detail ?? "", gate.reason);
    }
  }
  const {
    url,
    number: issueNumber,
    failure,
  } = await fileIssue(repoRoot, kept.title, kept.spec, () => Promise.resolve(forge), {
    labels,
    claimSuffix: suffix,
  });
  // Both markers go whichever way the create answered: a claim left standing after a
  // FAILED create would make the very rerun this path exists to enable refuse itself
  // as concurrent, and a filing that landed needs no claim — its bytes are on the
  // forge, and its `.filed` row is what refuses a later confirm.
  await discardKeptClaim(repoRoot, suffix, kept.title);
  if (url !== undefined) await markKeptFiled(repoRoot, suffix, kept.title);
  else await restoreKeptSpec(file, kept);
  return buildPlanResult({
    type: classifyPlanType(input.descriptor, input.type),
    title: kept.title,
    spec: kept.spec,
    ...(currentTarget ? { targetRepository: currentTarget } : {}),
    gaps: [],
    priorContext: [],
    issueUrl: url,
    issueNumber,
    filingFailure: failure,
    keptSpec: file,
    timings: finishTimings(),
  });
}

/**
 * Claim this rerun's marker, or say why it cannot file.
 *
 * `in-flight` — a marker for this title is on disk (its create has not answered) or
 * its filed twin is inside the freshness window, so a second confirm of the same
 * bytes is refused. `no-marker` — the write did not land, and filing without one
 * would let a concurrent confirm file the same spec unseen. `claimed` — go ahead.
 */
type KeptClaim = "claimed" | "in-flight" | "no-marker";

async function openKeptClaim(repoRoot: string, suffix: string, title: string): Promise<KeptClaim> {
  if (await keptClaimInFlight(repoRoot, title)) return "in-flight";
  const wrote = await writeKeptClaim(repoRoot, suffix, { title, at: new Date().toISOString() });
  if (!wrote) return "no-marker";
  return "claimed";
}

/** Record that this rerun's create landed, so a later confirm of it is refused too. */
async function markKeptFiled(repoRoot: string, suffix: string, title: string): Promise<void> {
  const file = `${keptSpecDir(repoRoot)}/${claimName(title, suffix)}.filed`;
  await writeFile(file, JSON.stringify({ v: 1, title, at: new Date().toISOString() })).catch(
    (err: unknown) =>
      trace(`plan-kept-filing: kept filed marker not written (${(err as Error).message})`),
  );
}

/**
 * Is a filing of this title in flight, or has one landed inside the window?
 *
 * A filing in flight holds `claim-<slug>-<suffix>.json`; the filing that landed left
 * `claim-<slug>-<suffix>.json.filed`. Either row, inside {@link RECENT_KEPT_CLAIM_MS},
 * is a confirm of these same bytes that a second create must not join — the pair
 * `concurrentFilingOf` reads for the cache path, and the reason one kept spec cannot
 * be filed twice. A row older than the window belongs to a process that died, and
 * must not refuse this title forever.
 */
async function keptClaimInFlight(repoRoot: string, title: string): Promise<boolean> {
  const dir = keptSpecDir(repoRoot);
  const prefix = `${CLAIM_PREFIX}${keptSlug(title)}-`;
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    if (!name.endsWith(".json") && !name.endsWith(".json.filed")) continue;
    const st = await fsStat(join(dir, name)).catch(() => undefined);
    if (st !== undefined && Date.now() - st.mtimeMs <= RECENT_KEPT_CLAIM_MS) return true;
  }
  return false;
}

/** Put a claimed kept file back so a later confirm can file it. Best-effort. */
async function restoreKeptSpec(file: string, kept: { title: string; spec: string }): Promise<void> {
  await writeFile(
    file,
    JSON.stringify({ v: 1, title: kept.title, spec: kept.spec, writtenAt: Date.now() }),
  ).catch((err: unknown) =>
    trace(`plan-kept-filing: kept spec could not be restored (${(err as Error).message})`),
  );
}

/** Remove this filing's own claim marker. Best-effort, and never blocks the report. */
async function discardKeptClaim(repoRoot: string, suffix: string, title: string): Promise<void> {
  const file = join(keptSpecDir(repoRoot), claimName(title, suffix));
  const removed = await discardKeptArtifact(file);
  if (!removed) trace(`plan-kept-filing: kept claim marker ${file} could not be removed`);
}

/** The refusal a kept filing returns without ever reaching the forge. */
function keptRefusal(
  input: PlanDriverInput,
  finishTimings: () => PlanPhaseTiming[],
  currentTarget: string | undefined,
  kept: { title: string; spec: string },
  detail: string,
  reason: FilingFailure["reason"] = "filing-in-progress",
): PlanResult {
  return haltResult({
    type: classifyPlanType(input.descriptor, input.type),
    title: kept.title,
    spec: `(not filed — ${detail})`,
    priorContext: [],
    failure: { reason, detail },
    timings: finishTimings(),
  });
}
