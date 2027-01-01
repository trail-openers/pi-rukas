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
import { stat as fsStat, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildPlanResult, haltResult } from "./plan-driver-halt.ts";
import { reviewedDigestOf } from "./plan-filing-claim.ts";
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
  HOME_PATH_REFUSAL_SPEC,
  HOME_PATH_REFUSAL_TITLE,
  type PlanPublicTextInput,
  hasPlanPublicHomePath,
  homePathInPublicTextFailure,
  planPublicTextForRun,
  scrubPlanText,
} from "./plan-public-text.ts";
import {
  type PlanDriverInput,
  type PlanPhaseTiming,
  type PlanResult,
  classifyPlanType,
  planTitle,
} from "./plan-types.ts";
import { trace } from "./trace.ts";

/**
 * How long a kept-spec claim marker refuses a second confirm (see
 * {@link keptClaimInFlight}). Exported so a test ages a marker against the window
 * itself rather than a copy of its length that can drift from it.
 */
export const RECENT_KEPT_CLAIM_MS = 10 * 60_000;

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
  publicText?: PlanPublicTextInput,
): Promise<PlanResult | undefined> {
  const rawTitle = planTitle(
    input.descriptor,
    classifyPlanType(input.descriptor, input.type),
    input.title,
  );
  const foldOpts = await planPublicTextForRun(repoRoot, undefined, publicText ?? {}, input);
  const foldedTitle = scrubPlanText(rawTitle, "", foldOpts).title;
  // Preserve the raw title's identity first. A folded title is only a fallback
  // for a digest-authorized recovery; without one it can name another plan.
  const rawFile = await findKeptSpec(repoRoot, rawTitle);
  const foldedFile =
    rawFile === undefined && input.reviewedDigest !== undefined && foldedTitle !== rawTitle
      ? await findKeptSpec(repoRoot, foldedTitle)
      : undefined;
  const useRawTitle = rawFile !== undefined || foldedFile === undefined;
  const file = useRawTitle ? rawFile : foldedFile;
  const title = useRawTitle ? rawTitle : foldedTitle;
  if (file === undefined) return undefined;
  const suffix = planRunSuffix();
  const kept = await claimKeptSpec(file, title);
  if (kept === undefined) return undefined;
  // The claim is what makes a second confirm of these same bytes refuse: the marker
  // is written BEFORE the create, and the filed marker stays after it lands, so
  // neither an in-flight sibling nor a confirm arriving after the filing can start a
  // create of its own. A filing that could not write its marker refuses rather than
  // filing unguarded — an unguarded filing is the duplicate this is for.
  const claim = await openKeptClaim(repoRoot, suffix, kept.title);
  if (claim === "in-flight") {
    // Nothing was filed and nothing will be by this call, so the bytes go back
    // UNCONSUMED under the name they had: they are claimed, not read-and-deleted, and
    // the filing that owns the marker is the one that will answer for them. The report
    // this refusal returns names this path, so it has to exist.
    await restoreKeptSpec(file, kept);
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
    await restoreKeptSpecUnderFreshName(file, kept);
    return keptRefusal(
      input,
      finishTimings,
      currentTarget,
      kept,
      "this filing could not write its in-flight marker, so it refused to file a kept spec that a concurrent identical confirm could not see",
    );
  }
  const folded = scrubPlanText(kept.title, kept.spec, foldOpts);
  const changed = folded.title !== kept.title || folded.body !== kept.spec;
  const homeRefusal =
    folded.residual ||
    (input.reviewedDigest !== undefined &&
      changed &&
      hasPlanPublicHomePath(kept.title, kept.spec, foldOpts));
  if (homeRefusal) {
    await discardKeptClaim(repoRoot, suffix, kept.title);
    await restoreKeptSpec(file, kept);
    return haltResult({
      type: classifyPlanType(input.descriptor, input.type),
      title: HOME_PATH_REFUSAL_TITLE,
      spec: HOME_PATH_REFUSAL_SPEC,
      priorContext: [],
      failure: homePathInPublicTextFailure(),
      timings: finishTimings(),
    });
  }
  if (!useRawTitle && input.reviewedDigest !== undefined) {
    const digest = reviewedDigestOf(
      kept.title,
      kept.spec,
      {
        labels: input.labels,
        provenance: input.provenance,
        ...(currentTarget ? { target: currentTarget } : {}),
        template: input.template?.sha256,
        original: input.original?.sha256,
      },
      foldOpts,
    );
    if (digest !== input.reviewedDigest) {
      await discardKeptClaim(repoRoot, suffix, kept.title);
      await restoreKeptSpec(file, kept);
      return undefined;
    }
  }
  if (input.reviewedDigest !== undefined && changed) {
    await discardKeptClaim(repoRoot, suffix, kept.title);
    await restoreKeptSpec(file, kept);
    return undefined;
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
  } = await fileIssue(
    repoRoot,
    folded.title,
    folded.body,
    () => Promise.resolve(forge),
    { labels, claimSuffix: suffix },
    input.descriptor,
  );
  // The markers go by the OUTCOME, not by the url: `fileIssue` answers a url on the
  // `created-comment-failed` arm as well, and there the report tells the operator to
  // POST THE KEPT TEXT as the issue's first comment and NOT to re-file — so those
  // bytes must still exist. A claim left standing after a genuinely FAILED create
  // would make the very rerun this path exists to enable refuse itself as concurrent.
  await discardKeptClaim(repoRoot, suffix, kept.title);
  // Where the bytes live after this call, for the report: `claimKeptSpec` renamed the
  // claimed copy away, so a restoration lands at a fresh name and the result must
  // name THAT path — the report points the operator at the only complete copy of the
  // full text, and a pointer to the claimed (now removed) name is a dead link.
  let restoredTo: string | undefined;
  if (failure?.reason === "created-comment-failed") {
    // An issue exists and carries the contract, so a second confirm must not file a
    // second one: the filed marker goes. And the full text is missing from the ticket,
    // so the kept file goes back — it is what the report names as the only complete
    // copy of it.
    await markKeptFiled(repoRoot, suffix, kept.title);
    restoredTo = await restoreKeptSpecUnderFreshName(file, kept);
  } else if (url !== undefined) await markKeptFiled(repoRoot, suffix, kept.title);
  else restoredTo = await restoreKeptSpecUnderFreshName(file, kept);
  return buildPlanResult({
    type: classifyPlanType(input.descriptor, input.type),
    title: folded.title,
    spec: folded.body,
    ...(currentTarget ? { targetRepository: currentTarget } : {}),
    gaps: [],
    priorContext: [],
    issueUrl: url,
    issueNumber,
    filingFailure: failure,
    keptSpec: restoredTo ?? file,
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
 *
 * The name is a TRUNCATION, so it filters candidates and does not identify them: the
 * marker's own stored `title` decides — see {@link claimMarkerHoldsTitle}. A row that names
 * no title cannot be compared, so it is refused while it is fresh, the way an unreadable row
 * is.
 */
async function keptClaimInFlight(repoRoot: string, title: string): Promise<boolean> {
  const dir = keptSpecDir(repoRoot);
  const prefix = `${CLAIM_PREFIX}${keptSlug(title)}-`;
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    if (!name.endsWith(".json") && !name.endsWith(".json.filed")) continue;
    const file = join(dir, name);
    const st = await fsStat(file).catch(() => undefined);
    if (st === undefined || Date.now() - st.mtimeMs > RECENT_KEPT_CLAIM_MS) continue;
    // The name is a truncation, so it filters candidates and cannot identify one: a row
    // that refuses this title has to NAME it. `writeKeptClaim` and `markKeptFiled` both
    // write the title into the row, so the comparison needs no new field and no renamed
    // marker — the smaller change over keying the name on a full-title digest. A marker
    // whose title is not this title belongs to a colliding plan and does not block this
    // filing.
    if (await claimMarkerHoldsTitle(file, title)) return true;
  }
  return false;
}

/**
 * Does this claim row name the title asked for?
 *
 * The comparison is on the stored `title`, never on the name: `slugOf` truncates at 48
 * characters, so every title sharing its first 48 slug characters shares the row's name, and
 * a row that blocked on the name alone refused every plan with that prefix — including one
 * whose filing never started. A row that names no title cannot be matched to anyone, so while
 * it is fresh it is treated the way an unreadable row is: a marker this scan cannot read is a
 * filing this confirm cannot see, and the duplicate is the costlier mistake. The caller has
 * already dropped everything older than the window, which is what bounds that caution to the
 * lifetime of the process that wrote the row.
 */
async function claimMarkerHoldsTitle(file: string, title: string): Promise<boolean> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8")) as { title?: unknown };
    return parsed.title !== undefined && parsed.title === title;
  } catch {
    return true;
  }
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

/**
 * Put a kept file back under a fresh suffix, after a filing that reached the forge.
 *
 * `claimKeptSpec` renames the file away and removes the claimed copy, so the path
 * this run claimed no longer exists. Writing it back under THIS run's suffix would
 * leave a file whose name says a filing that already answered still has bytes to
 * file, and a rerun of the same descriptor would pick those up as an untouched draft.
 * A fresh suffix keeps the title scan finding them while the name stops claiming a run
 * that has already been to the forge.
 */
async function restoreKeptSpecUnderFreshName(
  file: string,
  kept: { title: string; spec: string },
): Promise<string> {
  const dir = file.slice(0, file.lastIndexOf("/"));
  const name = file.slice(file.lastIndexOf("/") + 1);
  const dash = name.lastIndexOf("-");
  const suffixTail = planRunSuffix();
  const fresh =
    dash < 0 ? `${name}.${suffixTail}.json` : `${name.slice(0, dash + 1)}${suffixTail}.json`;
  const path = join(dir, fresh);
  await restoreKeptSpec(path, kept);
  return path;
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
