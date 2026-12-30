/**
 * plan-filing-claim — the claim / commit / release protocol for a verbatim
 * filing (#1043). Split out of plan-investigation-cache.ts along the 500-line
 * seam (AGENTS.md §12): the cache owns storage, keys and the entry guard; this
 * module owns the at-most-once hand-off of a reviewed entry to the forge.
 *
 * A verbatim filing is authorised by the DIGEST the operator was shown in the
 * dry run (`reviewedDigestOf`), not by the cache entry alone: a caller passes
 * the digest back, and the claim takes the entry only when the title + body on
 * disk hash to it. An entry altered after the dry run therefore cannot be filed
 * by an identical-input confirm that carries the original digest.
 *
 * Protocol: claim = atomic rename of the entry file (of N concurrent identical
 * confirms exactly one wins); commit = filed-marker, then drop the claim;
 * release = put the entry back (`link` never overwrites a fresher dry run).
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Forge } from "./forge-types.ts";
import type { FilingFailure } from "./plan-filing.ts";
import {
  type CacheInputs,
  type InvestigationCacheEntry,
  RECENT_FILING_WINDOW_MS,
  type ReviewedDryRun,
  entryFile,
  investigationCacheKey,
  readEntryAt,
  withinPlanCacheTtl,
} from "./plan-investigation-cache.ts";
import { type PlanProvenance, renderProvenance } from "./plan-provenance.ts";
import type { PlanGap } from "./plan-types.ts";
import { trace } from "./trace.ts";

/**
 * What a digest binds: the exact bytes a filing would send, PLUS the two things
 * the forge call carries that are NOT in the body.
 *
 * #1854 bumps the version tag to v3 and adds the target repository. A digest is
 * the operator's authorisation to file bytes they saw, and the destination is
 * part of what they authorised — so it is a digest term, and pre-#1854 dry runs
 * stop matching. The consequence is stated where it will be hit: a confirm whose
 * dry run was filed before the bump reports "the reviewedDigest does not match
 * the cached dry run", and the remedy is to re-run the dry run and confirm that
 * one. Nothing files under a digest the current code cannot reproduce.
 * `reviewedDigestOf` is the authorisation for a verbatim filing — the operator
 * was shown this digest in the dry run, and the confirm must echo it. Labels are
 * arguments to the create call, never body text, so a digest that covered only
 * title + spec would let a caller file the reviewed bytes under a DIFFERENT set
 * of labels. #1377 therefore adds both inputs and bumps the version tag: an
 * older dry run's digest no longer matches anything, which is correct — its
 * cached entry carries no labels to file with.
 */
export interface DigestInputs {
  title: string;
  spec: string;
  /** Sorted, deduped label list — the caller's order is not a digest input. */
  labels?: string[];
  provenance?: PlanProvenance;
  /**
   * #1854: the canonical identity of the repository this filing targets
   * (`host/owner/repo`), or absent for the session repository. Without this term
   * a reviewed dry run for repository A could be replayed against repository B:
   * the bytes are identical, so every hash agrees, and the issue lands in the
   * tracker the operator never saw. `undefined` and a real identity are distinct
   * terms, so "the session repo" is never confused with "some repo".
   */
  target?: string;
  /**
   * The SHA-256 of the caller's template (`plan --template`): the layout is part of
   * what the operator reviewed, so a filing in another layout must not match.
   * Absent = the default layout, and the tuple is the one it was before the term.
   */
  template?: string;
  /**
   * The SHA-256 of the person's original request (`plan --original`), kept verbatim in
   * the body. Absent = none, and the tuple is the one it was before the term.
   */
  original?: string;
}

/**
 * The optional digest inputs, so the two positional args stay the common call.
 *
 * Declared as `Omit<DigestInputs, ...>` and not as a second literal, which is
 * the whole point: `DigestInputs` is what `digestTuple` hashes, so a new digest
 * term added there is a member of THIS type too — a caller that forgot to pass
 * it is a type error, not a digest that silently omits a term on one side only.
 * A parallel hand-written shape drifts precisely when it matters (a new field is
 * hashed by the dry run and not by the confirm, and the confirm then refuses a
 * correct digest). The pre-#1377 digest is the cautionary case: labels and
 * provenance were arguments to the create call that a hand-written pair of
 * shapes could carry on one side.
 */
export type DigestExtra = Omit<DigestInputs, "title" | "spec">;

/**
 * The digest tuple: version tag, title, body, sorted deduped labels, rendered
 * provenance lines. The provenance term is the RENDERED lines, not the caller's
 * object — which is what makes render and digest agree by construction: both
 * read the same own keys through `markerLineOf`, so a marker the render would
 * not print cannot be covered by the digest either.
 */
function digestTuple(i: DigestInputs): string[] {
  return [
    "plan-reviewed-v3",
    i.title,
    i.spec,
    // Sorted AND deduped: a repeated label files the same issue, so it must not
    // be a digest input (the dry run and the confirm must agree on one ticket).
    JSON.stringify([...new Set(i.labels ?? [])].sort()),
    JSON.stringify(renderProvenance(i.provenance)),
    // #1854: the destination. Absent → "" — one spelling of "the session repo"
    // rather than the two (`undefined` and `""`) `JSON.stringify` would render
    // differently depending on which caller held the field.
    i.target ?? "",
    // The template's hash, only when there is one: a default-layout digest keeps
    // its bytes, and a dry run reviewed in a template never matches without it.
    ...(i.template === undefined ? [] : [`template:${i.template}`]),
    ...(i.original === undefined ? [] : [`original:${i.original}`]),
  ];
}

/**
 * The short digest of the exact filing a call would send: 16 hex chars of
 * sha256 over the title, the body, the labels and the rendered provenance. The
 * dry run reports it; a verbatim filing must echo it back.
 */
export function reviewedDigestOf(title: string, spec: string, extra: DigestExtra = {}): string {
  return createHash("sha256")
    .update(JSON.stringify(digestTuple({ title, spec, ...extra })))
    .digest("hex")
    .slice(0, 16);
}

/** A FILEABLE dry run this call holds exclusively until it commits or releases it. */
export interface ClaimedDryRun {
  reviewed: ReviewedDryRun;
  gaps: PlanGap[];
  ageMs: number;
  /**
   * Filing succeeded: leave a filed-marker for the cache lifetime (so a repeat
   * confirm returns the original issue) and drop the claim.
   */
  commit(url: string, details?: FiledMarkerDetails): Promise<void>;
  /** Filing failed: the entry is restored so a retry can file the same bytes. */
  release(): Promise<void>;
}

/**
 * Whether an entry may be filed under these inputs, digest and clock: fileable,
 * same key (lineage + HEAD), inside the expiry, and (when given) hashing to the
 * digest the operator was shown. Used BEFORE the claim and again on the claimed
 * bytes, so a check never relies on a file that changed underneath it.
 *
 * The labels/provenance the digest must cover are read from the ENTRY, not from
 * the caller: `CacheInputs` is deliberately not keyed on them (a different label
 * set is the same plan, and the digest is the guard), so the only bytes a
 * verbatim filing may send are the ones the dry run recorded and hashed.
 */
function fileableEntry(
  entry: InvestigationCacheEntry | undefined,
  inputs: CacheInputs,
  digest: string | undefined,
  now: number,
): entry is InvestigationCacheEntry {
  if (!entry || !entry.reviewed.fileable || entry.key !== investigationCacheKey(inputs)) {
    return false;
  }
  if (!withinPlanCacheTtl(now - entry.createdAt)) return false;
  return (
    digest === undefined ||
    reviewedDigestOf(entry.reviewed.title, entry.reviewed.spec, {
      labels: entry.reviewed.labels,
      provenance: entry.reviewed.provenance,
      // #1854: the target the ENTRY recorded — the repository its author saw —
      // never the one this call happens to be running against.
      target: entry.reviewed.target,
      template: entry.reviewed.template,
      original: entry.reviewed.original,
    }) === digest
  );
}

/** Filed-marker path for an entry file (`<lineage>.filed`, not `.json`, so readers skip it). */
const markerOf = (file: string): string => file.replace(/\.json$/, ".filed");

export interface FiledMarkerDetails {
  failure?: FilingFailure;
  keptSpec?: string;
}

type FiledMarker = FiledMarkerDetails & { at?: unknown; url?: unknown; keySha?: unknown };

async function readFiledMarker(file: string): Promise<FiledMarker | undefined> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`filed marker ${file} could not be read: ${(err as Error).message}`);
  }
  try {
    const marker = JSON.parse(text) as FiledMarker | null;
    if (!marker || typeof marker !== "object" || Array.isArray(marker)) {
      throw new Error("not an object");
    }
    return marker;
  } catch (err) {
    throw new Error(`filed marker ${file} could not be parsed: ${(err as Error).message}`);
  }
}

/** The issue and any incomplete-filing remedy recorded for this lineage and HEAD. */
export async function filedMarkerInfo(
  cacheDir: string,
  inputs: CacheInputs,
  now: number = Date.now(),
): Promise<(FiledMarkerDetails & { url: string; at: number }) | undefined> {
  const file = markerOf(entryFile(cacheDir, inputs));
  const marker = await readFiledMarker(file);
  if (marker === undefined) return undefined;
  if (typeof marker.keySha !== "string") {
    throw new Error(`filed marker ${file} has no valid keySha`);
  }
  if (marker.keySha !== inputs.keySha) return undefined;
  if (typeof marker.url !== "string" || marker.url.length === 0) {
    throw new Error(`filed marker ${file} has no valid issue url`);
  }
  if (marker.at !== undefined && (typeof marker.at !== "number" || !Number.isFinite(marker.at))) {
    throw new Error(`filed marker ${file} has no valid timestamp`);
  }
  const modified = await fs.stat(file).then(
    (st) => st.mtimeMs,
    (err) => {
      throw new Error(`filed marker ${file} could not be inspected: ${(err as Error).message}`);
    },
  );
  const at = typeof marker.at === "number" ? Math.min(marker.at, modified) : modified;
  if (!withinPlanCacheTtl(now - at)) return undefined;
  const failure =
    marker.failure?.reason === "created-comment-failed" && typeof marker.failure.detail === "string"
      ? marker.failure
      : undefined;
  return {
    url: marker.url,
    at,
    ...(failure ? { failure } : {}),
    ...(typeof marker.keptSpec === "string" ? { keptSpec: marker.keptSpec } : {}),
  };
}

/** The issue address recorded for this lineage and HEAD, if its marker is readable and unexpired. */
export async function filedMarkerUrl(
  cacheDir: string,
  inputs: CacheInputs,
  now: number = Date.now(),
): Promise<string | undefined> {
  return (await filedMarkerInfo(cacheDir, inputs, now))?.url;
}

/** Record a successful filing for the cache lifetime. */
export async function writeFiledMarker(
  cacheDir: string,
  inputs: CacheInputs,
  url: string,
  now: number = Date.now(),
  details: FiledMarkerDetails = {},
): Promise<boolean> {
  const file = markerOf(entryFile(cacheDir, inputs));
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(tmp, JSON.stringify({ at: now, url, keySha: inputs.keySha, ...details }));
    await fs.rename(tmp, file);
    return true;
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    trace(`plan-filing-claim: filed-marker write failed (${(err as Error).message})`);
    return false;
  }
}

/**
 * Record a create before fileIssue can await an overflow comment or any later
 * filing work. The claim remains until commit; this marker is the durable record
 * if the process stops in that later work.
 */
export function withFiledMarkerOnCreate(
  forge: Forge,
  cacheDir: string,
  inputs: CacheInputs,
): Forge {
  const wrapped = Object.create(forge) as Forge;
  wrapped.issueCreate = async (title, body, opts) => {
    const issue = await forge.issueCreate(title, body, opts);
    if (issue.url) await writeFiledMarker(cacheDir, inputs, issue.url);
    return issue;
  };
  return wrapped;
}

/**
 * Put a claimed entry back. `link` never overwrites: a fresher dry run that
 * wrote the entry while this claim was held wins, and the older bytes are
 * dropped. Only EEXIST (a fresher entry) and ENOENT (the claim is already gone)
 * are benign; any other link failure (a filesystem without hard links, EPERM)
 * falls back to a rename, and the claim is kept if that fails too — a kept
 * claim is still visible to concurrentFilingOf, a dropped one is not.
 */
async function restoreClaim(claim: string, file: string): Promise<void> {
  try {
    await fs.link(claim, file);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EEXIST" && code !== "ENOENT") {
      const fresherExists = await fs.stat(file).then(
        () => true,
        () => false,
      );
      if (!fresherExists) {
        try {
          await fs.rename(claim, file);
          return;
        } catch (renameErr) {
          trace(
            `plan-filing-claim: restore failed — claim kept for the sweep (${(renameErr as Error).message})`,
          );
          return;
        }
      }
    }
  }
  await fs.rm(claim, { force: true }).catch(() => undefined);
}

/**
 * Claim the reviewed spec of a FILEABLE dry run whose inputs and HEAD match,
 * inside the expiry. With `digest`, the entry's title + body must hash to it
 * (`reviewedDigestOf`). The digest is checked BEFORE the rename: a call that
 * would not file never takes the entry, so it cannot make a concurrent correct
 * confirm see "filing-in-progress". After the rename the CLAIMED bytes are
 * checked again (the entry may have been replaced in between); a mismatch puts
 * them back. A crash after the claim drops the entry without filing —
 * at-most-once, never a second copy. Undefined for a miss, a non-fileable or
 * malformed entry, or a digest mismatch.
 */
export async function claimFileableDryRun(
  cacheDir: string,
  inputs: CacheInputs,
  opts: { now?: number; digest?: string } = {},
): Promise<ClaimedDryRun | undefined> {
  const now = opts.now ?? Date.now();
  const file = entryFile(cacheDir, inputs);
  if (!fileableEntry(await readEntryAt(file), inputs, opts.digest, now)) return undefined;
  const claim = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.claim`;
  try {
    await fs.rename(file, claim);
  } catch {
    return undefined;
  }
  // rename keeps the entry's own mtime (the dry run's write time). Stamp the claim
  // now, so its freshness is the claim's age — not the dry run's — for a racing
  // identical confirm (concurrentFilingOf) and for the sweep.
  await fs.utimes(claim, now / 1000, now / 1000).catch((err: unknown) => {
    trace(
      `plan-filing-claim: utimes failed — the claim keeps the dry run's write time (${(err as Error).message})`,
    );
  });
  const entry = await readEntryAt(claim);
  if (!fileableEntry(entry, inputs, opts.digest, now)) {
    await restoreClaim(claim, file);
    return undefined;
  }
  const ageMs = now - entry.createdAt;
  return {
    reviewed: entry.reviewed,
    gaps: entry.gaps,
    ageMs,
    commit: async (url, details) => {
      // Marker first: there is never a moment with neither claim nor marker. If the
      // marker cannot be written the claim is KEPT — it is what concurrentFilingOf
      // reads, so an identical confirm is still refused.
      if (!(await writeFiledMarker(cacheDir, inputs, url, Date.now(), details))) return;
      await fs.rm(claim, { force: true }).catch(() => undefined);
    },
    release: () => restoreClaim(claim, file),
  };
}

/**
 * Whether an identical confirm is already filing this lineage, or has filed it.
 * A caller whose claim missed must consult this before running the
 * full pipeline: a miss there re-investigates and can file a second issue while
 * the first is still in flight. Undefined for a plain miss.
 */
export async function concurrentFilingOf(
  cacheDir: string,
  inputs: CacheInputs,
  now: number = Date.now(),
): Promise<(FiledMarkerDetails & { url?: string }) | undefined> {
  const file = entryFile(cacheDir, inputs);
  // A filed marker is the durable answer for the lineage at its recorded HEAD,
  // not a ten-minute notification. The cache entry may be gone; the issue exists.
  const filed = await filedMarkerInfo(cacheDir, inputs, now).catch((err: unknown) => {
    trace(
      `plan-filing-claim: filed marker could not be read (${(err as Error).message}) — refusing the pipeline`,
    );
    return null;
  });
  if (filed === null) return {};
  if (filed) return filed;
  const prefix = `${path.basename(file)}.`;
  const names = await fs.readdir(cacheDir).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(".claim")) continue;
    const st = await fs.stat(path.join(cacheDir, name)).catch(() => undefined);
    if (st && now - st.mtimeMs <= RECENT_FILING_WINDOW_MS) return {};
  }
  return undefined;
}
