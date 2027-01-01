/**
 * plan-investigation-cache — reuse a confirmed dry run's investigation.
 *
 * `start_plan_driver` is non-resumable, so a confirmed dry run used to pay
 * inventory + duplicate-risk + the angle fan-out a second time before filing
 * (the largest modeled cost item, outputs/spec-driven-plan-driver-gap.md).
 * A successful dry run now stores its inventory and investigation barrier
 * (duplicate-risk verdict, angle items, NEVER CLAIM disclosure); a filing run
 * whose descriptor, context, type and git HEAD all match, within a bounded
 * expiry, reuses them. Drafting, validation and the gap gate ALWAYS re-run —
 * the gate verdict is the part whose freshness matters most.
 *
 * The same file also carries the dry run's gap-gate findings. The gate is
 * seeded with them as "already settled" (plan-gaps.ts) on hit and miss alike,
 * so a re-review does not re-raise what the operator already saw.
 *
 * It also carries the dry run's FINAL drafted spec (title + body, byte-exact)
 * and its fileability verdict. An identical confirming call whose dry run was
 * fileable files that spec verbatim (plan-confirm.ts) — the operator reviewed
 * exactly those bytes, so nothing is re-investigated, re-drafted or re-gated.
 * A non-fileable dry run is cached too, but only feeds the investigation reuse
 * and gate seed; it never files on its own. The claim/commit protocol that
 * hands a fileable entry to the forge lives in plan-filing-claim.ts.
 *
 * Staleness is keyed on git HEAD and epic depth (both change the drafted spec).
 * #1132: the HEAD in that key is origin/<default>, what investigators read
 * (plan-base-tree.ts); a run with no origin SHA neither reads nor writes the cache.
 * Uncommitted working-tree edits are NOT part of the key; the result says so
 * (plan-tool.ts).
 *
 * Storage: one file per lineage (descriptor + context + type) under the clone's
 * git common dir (`<common-dir>/pi-plan-cache/`), so it is never tracked.
 * `PI_ENSEMBLE_PLAN_CACHE_DIR` (absolute) moves it outside the clone, for a
 * launcher that makes a fresh clone per turn (#1224); entries there sit in a
 * per-repository subdirectory keyed on the origin URL, so two repositories
 * sharing one directory never see each other's dry runs while two clones of
 * the same repository do. The stored entry carries the full key; a reader
 * accepts it only on an exact key match, inside the expiry (planCacheTtlMs,
 * `PI_ENSEMBLE_PLAN_CACHE_TTL_MS`), and only when every field the
 * pipeline dereferences is well-formed (a malformed entry is a miss, never a
 * crash). Every failure fails open: an unreadable or corrupt entry is a miss,
 * and a failed write costs only the next run's reuse — never the run itself.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { MechanicalInventory } from "./plan-draft.ts";
import type { InvestigationResult } from "./plan-investigate.ts";
import { isCacheEntry } from "./plan-investigation-guard.ts";
import { assemblePriorContext } from "./plan-prior-context-assembly.ts";
import type { PlanProvenance } from "./plan-provenance.ts";
import type { PlanGap, PlanType } from "./plan-types.ts";
import { trace } from "./trace.ts";
import { cleanupDriverWorktree } from "./worktree-deletion-audit.ts";

const execFileP = promisify(execFile);

/** Default expiry: a dry run older than this is not reused (2 hours). */
export const INVESTIGATION_CACHE_TTL_MS = 2 * 60 * 60_000;

/**
 * The expiry in force, read per call (#1224): `PI_ENSEMBLE_PLAN_CACHE_TTL_MS`
 * overrides the default. `0` disables the expiry — the convention of the
 * `*_INACTIVITY_TIMEOUT_MS` knobs, where 0 disables the bound — so an operator
 * answering hours later from a phone can still confirm the reviewed spec.
 * Anything that is not a non-negative integer is ignored (traced).
 */
export function planCacheTtlMs(): number {
  const raw = process.env.PI_ENSEMBLE_PLAN_CACHE_TTL_MS;
  if (raw === undefined || raw.trim() === "") return INVESTIGATION_CACHE_TTL_MS;
  const n = Number(raw);
  if (Number.isSafeInteger(n) && n >= 0) return n === 0 ? Number.POSITIVE_INFINITY : n;
  trace(
    `plan-investigation-cache: PI_ENSEMBLE_PLAN_CACHE_TTL_MS="${raw}" is not a non-negative integer — using the ${INVESTIGATION_CACHE_TTL_MS}ms default`,
  );
  return INVESTIGATION_CACHE_TTL_MS;
}

/** Whether a dry run of this age is inside the expiry (a negative age — a clock jump — is not). */
export function withinPlanCacheTtl(ageMs: number): boolean {
  return ageMs >= 0 && ageMs <= planCacheTtlMs();
}

/**
 * How long a claim (an in-flight filing) or a filed-marker (a filing that just
 * completed) refuses a concurrent identical confirm. Filing is seconds; a claim
 * older than this is a crash leftover and no longer counts.
 */
export const RECENT_FILING_WINDOW_MS = 10 * 60_000;

export interface CacheInputs {
  descriptor: string;
  context?: string;
  type: PlanType;
  /** origin/<default> when the run read it (#1132), else local HEAD. */
  keySha: string;
  /** Resolved epic recursion depth (`input.depth ?? 0`): it changes drafting and validation. */
  depth?: number;
  /**
   * #1856: the existing issue this plan is for. Part of the lineage because it
   * changes the duplicate-risk verdict and the drafted body's exclusion
   * disclosure: a cached investigation gathered WITHOUT it must never satisfy a
   * confirm WITH it (the cached HIGH against the plan's own subject would
   * re-halt the very plan the field exists to unblock), and one gathered WITH it
   * must never satisfy a confirm without it (that would let a caller drop the
   * number and inherit a downgrade it never earned). `undefined` is a distinct
   * lineage from a number, so `?? null` keeps the two apart — the reasoning
   * `lineageOf` already applies to `context`.
   *
   * The type is `number | undefined`, not a branded positive int, because this
   * seam is exported and called with whatever the caller holds. `lineageOf`
   * therefore normalises through {@link lineageSourceIssue} rather than trusting
   * it: `JSON.stringify` renders `NaN`/`±Infinity` as `null`, which would hand a
   * malformed value the ABSENT case's lineage — and that lineage is exactly the
   * one whose cached HIGH has not been through the #1856 post-filter.
   */
  sourceIssue?: number;
  /**
   * #1854: the canonical identity of the repository the run files into
   * (`host/owner/repo`), absent for the session repository. Part of the lineage
   * because the repository changes everything about the plan: which code the
   * angles read, which tracker the issue lands in, and which repo's labels exist.
   * Without it, a same-descriptor plan for two repositories reads each other's
   * cached barrier — and a dry run reviewed against repository A could satisfy a
   * confirm aimed at B, whose label gate has never seen B's label set. The
   * `reviewedDigest` alone does not cover this: it guards the bytes, not the
   * destination of the run that produced them.
   */
  target?: string;
  /**
   * The SHA-256 of the caller's template (`plan --template`): a dry run filled in
   * one layout never answers a confirm in another. Absent = the default layout.
   */
  template?: string;
  /** The SHA-256 of the original request (`plan --original`); absent = none. */
  original?: string;
}

export interface CachedInvestigation {
  inventory: MechanicalInventory;
  barrier: InvestigationResult;
  /** The dry run's gap-gate findings — seed for the gate on a miss. */
  gaps: PlanGap[];
  /** What the dry run drafted and whether it was fileable (#1043). */
  reviewed: ReviewedDryRun;
}

/** The reviewed dry run: the exact title/body the operator saw, and its verdict. */
export interface ReviewedDryRun {
  /**
   * False when the dry run's gap gate or validation blocked filing (an
   * unresolved CRITICAL gap, a gate that never ran, an unparseable review).
   * Duplicate-risk and precheck halts never reach the cache at all.
   */
  fileable: boolean;
  title: string;
  spec: string;
  priorContext: { source: string; fact: string }[];
  /** Angles that failed in the dry run — disclosed again on a verbatim filing. */
  failedAngles?: { name: string; detail: string }[];
  /**
   * #1377: the labels the dry run would file with, and its provenance. Stored on
   * the reviewed entry (NOT on `CacheInputs` — a different label set is the same
   * plan, and the reviewedDigest is the guard) because they are part of what the
   * operator reviewed and part of that digest, so a verbatim filing must send
   * exactly these and no others. Absent on entries written before #1377; a
   * missing pair means "none was asked for", which is the pre-#1377 behaviour.
   */
  labels?: string[];
  provenance?: PlanProvenance;
  /**
   * #1854: the repository the dry run targeted, recorded so a confirm aimed at a
   * DIFFERENT repository can be diagnosed. The lineage already makes that pair
   * miss the cache rather than file the wrong repo's spec, but a miss with a
   * digest is reported as "THE REVIEWED SPEC CHANGED" — which sends the operator
   * to re-read a spec that did not change, when what changed is the destination.
   * This is the fact the miss reason quotes. Absent = the session repository.
   */
  target?: string;
  /** The SHA-256 of the template the dry run was filled in; absent = the default layout. */
  template?: string;
  /** The SHA-256 of the original request the dry run kept; absent = none. */
  original?: string;
}

export interface InvestigationCacheEntry extends CachedInvestigation {
  key: string;
  createdAt: number;
}

export interface PlanGitState {
  /** The cache key: origin/<default> when the run read it (#1132), else local HEAD. */
  keySha: string;
  cacheDir: string;
}

/** The part of a run's base the cache keys on: its origin SHA, or why there is none. */
type BaseRef = { baseSha?: string; baseFallback?: string };

type GitStateFn = (repoRoot: string, base: BaseRef) => Promise<PlanGitState | undefined>;

let _gitStateOverride: GitStateFn | null = null;

/** Set a git-state stub (HEAD + cache dir) for the next runs (tests). `null` clears it. */
export function setPlanGitStateFn(fn: GitStateFn | null): void {
  _gitStateOverride = fn;
}

/**
 * HEAD and the per-clone cache dir. Undefined when HEAD is unreadable (for
 * example an unborn branch) — caching is then skipped and the run proceeds
 * exactly as it did before this module existed.
 * #1132: "HEAD" in this comment is the run's origin/<default> SHA, not local HEAD;
 * the key is that SHA, so without one there is no key.
 */
export async function resolvePlanGitState(
  repoRoot: string,
  base: BaseRef,
): Promise<PlanGitState | undefined> {
  if (_gitStateOverride) return _gitStateOverride(repoRoot, base);
  // PI_ENSEMBLE_PLAN_CACHE=0 (set by smoke-tests/lib/verify-loop.sh): no real
  // lookup, so a test without an explicit stub cannot touch the real clone's cache.
  if (process.env.PI_ENSEMBLE_PLAN_CACHE === "0") return undefined;
  if (base.baseSha === undefined) {
    trace(
      `plan-investigation-cache: no origin key (${base.baseFallback ?? "no origin/HEAD"}) — cache skipped for this run`,
    );
    return undefined;
  }
  try {
    const { stdout } = await execFileP(
      "git",
      ["-C", repoRoot, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { timeout: 10_000 },
    );
    const commonDir = stdout.trim();
    if (!commonDir) return undefined;
    return {
      keySha: base.baseSha,
      cacheDir: await planCacheDir(repoRoot, commonDir),
    };
  } catch (err) {
    trace(
      `plan-investigation-cache: git state unreadable — caching skipped (${(err as Error).message})`,
    );
    return undefined;
  }
}

const digest = (parts: unknown[]): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/**
 * Where this clone's entries live: `<common-dir>/pi-plan-cache` by default, or
 * `$PI_ENSEMBLE_PLAN_CACHE_DIR/<repo>` (#1224). `<repo>` is a digest of the
 * origin URL — stable across fresh clones of one repository, distinct between
 * repositories — or of the common dir when there is no origin. A relative
 * override is ignored (traced): it would resolve against the process's cwd.
 */
async function planCacheDir(repoRoot: string, commonDir: string): Promise<string> {
  const override = process.env.PI_ENSEMBLE_PLAN_CACHE_DIR?.trim();
  if (!override) return path.join(commonDir, "pi-plan-cache");
  if (!path.isAbsolute(override)) {
    trace(
      `plan-investigation-cache: PI_ENSEMBLE_PLAN_CACHE_DIR="${override}" is not absolute — using the per-clone cache`,
    );
    return path.join(commonDir, "pi-plan-cache");
  }
  const origin = await execFileP("git", ["-C", repoRoot, "config", "--get", "remote.origin.url"], {
    timeout: 10_000,
  }).then(
    (r) => r.stdout.trim(),
    () => "",
  );
  return path.join(override, digest(["plan-repo-v1", origin || `local:${commonDir}`]).slice(0, 16));
}

/**
 * The inputs that name one plan, everything except git HEAD. Depth is part of
 * the lineage: a sub-issue drafted at depth 3 is a different plan from the same
 * descriptor at depth 0, so a confirm must never file the other one's spec.
 */
/**
 * The lineage's view of `sourceIssue`: a real issue number, or `null` for
 * "none" — never a `JSON.stringify`-collapsible number. `NaN`, `±Infinity` and
 * `0` are not issue numbers, and a value that is not one may not borrow the
 * absent case's lineage, so each gets its own stable string identity instead.
 * The two entry points already refuse these (`parseSourceIssueParam`,
 * `parseIssueFlag`); this is the seam's own guarantee, because the seam is
 * exported and its callers are not only those two.
 */
function lineageSourceIssue(v: number | undefined): number | string | null {
  if (v === undefined) return null;
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : `invalid:${String(v)}`;
}

function lineageOf(i: Omit<CacheInputs, "keySha">): string {
  // `?? null` keeps an absent context (undefined) distinct from "" and " ", and
  // an absent source issue (#1856) distinct from any number.
  return digest([
    "plan-lineage-v2",
    i.descriptor.trim(),
    i.context ?? null,
    i.type,
    i.depth ?? 0,
    lineageSourceIssue(i.sourceIssue),
    // #1854: the target repository, so two repositories never share a lineage.
    // Bumped with it: an entry written under v1 predates the term, so it cannot
    // answer for a run that has one.
    i.target ?? "",
    // The template, only when there is one, so a default-layout lineage keeps its key.
    ...(i.template === undefined ? [] : [`template:${i.template}`]),
    ...(i.original === undefined ? [] : [`original:${i.original}`]),
  ]);
}

/** Full cache key: the lineage plus git HEAD. */
export function investigationCacheKey(i: CacheInputs): string {
  return digest(["plan-investigation-v1", lineageOf(i), i.keySha]);
}

/** The entry file for one lineage (exported for the claim protocol, plan-filing-claim.ts). */
export function entryFile(cacheDir: string, i: Omit<CacheInputs, "keySha">): string {
  return path.join(cacheDir, `${lineageOf(i)}.json`);
}

// The entry guard itself lives in plan-investigation-guard.ts (the 500-line
// seam): it validates every field the pipeline dereferences from a cached entry
// — the barrier's findings and their tool uses, the gaps, the inventory, the
// reviewed spec and its facts — so a malformed or hand-edited entry is a miss
// rather than a crash deep inside drafting or filing.

export async function readEntryAt(file: string): Promise<InvestigationCacheEntry | undefined> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
    return isCacheEntry(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function readEntry(
  cacheDir: string,
  i: Omit<CacheInputs, "keySha">,
): Promise<InvestigationCacheEntry | undefined> {
  return readEntryAt(entryFile(cacheDir, i));
}

/**
 * Fail closed on cache shape (#1043 review). The guard above proves the entry is
 * well-formed; this runs the consumers the pipeline will apply to it (the
 * inventory's prior-context assembly, the barrier's findings and disclosure, the
 * gap gate's settled list) once, up front. Anything that throws is a miss, traced,
 * never a crash deep inside drafting.
 */
function consumable(entry: InvestigationCacheEntry, context: string | undefined): boolean {
  try {
    assemblePriorContext(context, entry.inventory);
    // The reads the pipeline makes: failed-angle disclosure, the NEVER CLAIM
    // disclosure, and each settled gap's text. Every one must yield a string.
    const reads = [
      ...entry.barrier.findings.filter((f) => !f.ok).map((f) => f.failure ?? "failed"),
      entry.barrier.neverClaimDisclosure.join("\n"),
      ...entry.gaps.map((g) => `${g.description}${g.resolution}`),
    ];
    return reads.every((r) => typeof r === "string");
  } catch (err) {
    trace(
      `plan-investigation-cache: cached entry unusable by the pipeline — treated as a miss (${(err as Error).message})`,
    );
    return false;
  }
}

function barrierForReuse(entry: InvestigationCacheEntry, type: PlanType): InvestigationResult {
  const barrier = entry.barrier;
  if (type === "chore" || type === "spike") {
    // A legacy cache predates the type skip; never let its verdict revive one.
    return { ...barrier, duplicateCheck: "skipped-by-type", duplicateRisk: undefined };
  }
  if (barrier.duplicateCheck !== undefined) return barrier;
  // Before the discriminant existed, a present verdict meant the child ran;
  // an absent one meant its dispatch failed. Preserve that legacy meaning.
  return {
    ...barrier,
    duplicateCheck: barrier.duplicateRisk === undefined ? "failed" : "ran",
  };
}

/**
 * The reusable investigation for these exact inputs, with the dry run's age.
 * Undefined on any mismatch (key, expiry, missing, corrupt or unusable file).
 */
export async function readInvestigationCache(
  cacheDir: string,
  inputs: CacheInputs,
  now: number = Date.now(),
): Promise<{ cached: CachedInvestigation; ageMs: number } | undefined> {
  const entry = await readEntry(cacheDir, inputs);
  if (!entry || entry.key !== investigationCacheKey(inputs)) return undefined;
  const ageMs = now - entry.createdAt;
  if (!withinPlanCacheTtl(ageMs)) return undefined;
  if (!consumable(entry, inputs.context)) return undefined;
  return { cached: { ...entry, barrier: barrierForReuse(entry, inputs.type) }, ageMs };
}

/**
 * Drop a lineage's entry. Two callers, one rule, because both need the same
 * thing: no fileable verdict survives for an identical confirm to file verbatim.
 * (a) A dry run calls it at its start, so a dry run that halts before it can
 * cache a verdict (precheck, duplicate risk, a failed angle fan-out, a draft
 * that does not validate) leaves no stale fileable entry behind. (b) A successful
 * filing calls it, so an identical confirm after the filing cannot file the same
 * spec a second time. Fails open: an entry that cannot be removed is merely
 * reusable (and, after a filing, guarded by the filed-marker).
 */
export async function dropInvestigationCache(cacheDir: string, inputs: CacheInputs): Promise<void> {
  const file = entryFile(cacheDir, inputs);
  await cleanupDriverWorktree({ command: "plan-investigation-cache.ts", target: file }, () =>
    fs.rm(file, { force: true }).catch(() => undefined),
  );
}

/**
 * The gap-gate findings of the most recent dry run for this lineage, at ANY
 * head and age. These seed a gate re-run; they are never a verdict. An entry the
 * pipeline cannot consume seeds nothing (fail closed, as readInvestigationCache).
 */
export async function readSettledGaps(cacheDir: string, inputs: CacheInputs): Promise<PlanGap[]> {
  const entry = await readEntry(cacheDir, inputs);
  if (!entry || !consumable(entry, inputs.context)) return [];
  return entry.gaps;
}

/**
 * Store a successful dry run. Gaps are de-duplicated by description (the same
 * union rule as the gate loop's residual disclosure). Writes atomically via a
 * temp file + rename, and never throws.
 */
export async function writeInvestigationCache(
  cacheDir: string,
  inputs: CacheInputs,
  payload: CachedInvestigation,
  now: number = Date.now(),
): Promise<void> {
  const gaps = [...new Map(payload.gaps.map((g) => [g.description, g])).values()];
  const entry: InvestigationCacheEntry = {
    ...payload,
    gaps,
    key: investigationCacheKey(inputs),
    createdAt: now,
  };
  const file = entryFile(cacheDir, inputs);
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(tmp, JSON.stringify(entry));
    await fs.rename(tmp, file);
  } catch (err) {
    await cleanupDriverWorktree({ command: "plan-investigation-cache.ts", target: tmp }, () =>
      fs.rm(tmp, { force: true }).catch(() => undefined),
    );
    trace(
      `plan-investigation-cache: write failed — dry run not cached (${(err as Error).message})`,
    );
    return;
  }
  await sweepStale(cacheDir, now);
}

/**
 * Remove expired entries and crash leftovers (stale claims, markers, temp files)
 * so the per-clone cache directory cannot grow without bound.
 */
async function sweepStale(cacheDir: string, now: number): Promise<void> {
  const names = await fs.readdir(cacheDir).catch(() => [] as string[]);
  const ttl = planCacheTtlMs();
  for (const name of names) {
    const limit = name.endsWith(".json") ? ttl : RECENT_FILING_WINDOW_MS;
    const p = path.join(cacheDir, name);
    const st = await fs.stat(p).catch(() => undefined);
    if (st && now - st.mtimeMs > limit) {
      await cleanupDriverWorktree({ command: "plan-investigation-cache.ts", target: p }, () =>
        fs.rm(p, { force: true }).catch(() => undefined),
      );
    }
  }
}
