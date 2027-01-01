/**
 * plan-kept-spec — the drafted spec a filing keeps BEFORE it touches the forge.
 *
 * The field run's eight refused plans each paid an eight-to-fifty-minute
 * investigation and then lost the drafted bytes: the only persisted copy of a
 * spec was the investigation-cache entry, and the function that resolves the git
 * state answers `undefined` — no cache at all — when there is no `origin/<default>`
 * commit or the cache is switched off. A filing whose create was refused therefore
 * had nothing to file and nothing to keep, and the rerun paid the whole plan again.
 *
 * So a filing writes the drafted spec itself, before the create, and removes it
 * only when the filing landed. It is the load-bearing artefact: the report names
 * its path on every failure, and a confirm whose create failed files those bytes
 * instead of re-investigating. The investigation cache stays an optimisation —
 * consulted only when the git state answered — and this module is what makes the
 * failure arm survivable with or without it.
 *
 * Two rules the shape enforces:
 *
 *   1. **One file per filing.** Every name this module writes carries a per-run
 *      suffix, so two filings in flight cannot land on one another's bytes. A
 *      fixed path here is the defect AC5 names.
 *   2. **Claimed, not read.** A kept spec is filed by exactly one rerun: claiming
 *      renames it away, so a second confirm of the same descriptor finds nothing
 *      rather than filing somebody else's draft twice. What the claim consumes is a
 *      kept spec — a row whose own bytes are not one is put back under the name it had,
 *      because nothing could ever file it and the bytes are the only record the filing
 *      left behind.
 *   3. **A bounded scan.** A lookup opens the newest few candidates and no more: the name
 *      it scans for is a truncation, so one slug can address arbitrarily many rows.
 *
 * It never throws and never refuses a filing: the kept file is what makes a
 * refusal recoverable, and a read-only or full checkout degrades to a report that
 * says the spec could not be kept — still honest, just without a path.
 *
 * There is deliberately no knob for the directory. The kept artefacts a filing
 * writes live beside the dropped-items artefact, in the same git-excluded
 * directory, under one writer (`work-driver-git-exclude.ts`).
 */
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { DROPPED_ARTIFACT_DIR } from "./plan-dropped-budget.ts";
import { trace } from "./trace.ts";
import { ensureGitExclude } from "./work-driver-git-exclude.ts";

/** The suffix one filing puts on everything it writes (claim marker + kept spec). */
export function planRunSuffix(): string {
  return `${String(process.pid)}.${Math.random().toString(36).slice(2, 10)}`;
}

/** Where kept specs live: beside the other kept plan artefacts, under `.pi/`.
 *
 * The kept-artefact directory is project-relative, so the tree it sits in is a
 * parameter. A RELATIVE root is refused rather than honoured: the caller's cwd is
 * nobody's notion of the project, and a relative override under a name that reads
 * as absolute is the bug class this module exists to avoid. */
export function keptSpecDir(repoRoot: string): string {
  if (repoRoot.trim() === "" || !isAbsolute(repoRoot)) {
    trace(`plan-kept-spec: refusing the relative project root "${repoRoot}"`);
    return join(process.cwd(), DROPPED_ARTIFACT_DIR, "plan-kept");
  }
  return join(repoRoot, DROPPED_ARTIFACT_DIR, "plan-kept");
}

/** A title → a filename slug; the human half of "findable from the report". */
function slugOf(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "plan"
  );
}

/** The bytes a kept file holds: enough to re-file, and to say what was filed. */
interface KeptFile {
  v: 1;
  title: string;
  spec: string;
  writtenAt: number;
  /** Raw recovery identity when the public title was scrubbed; never rendered as the title. */
  recoveryTitle?: string;
}

/** The directory, created on demand. A directory we cannot make is no kept file. */
async function ensureDir(repoRoot: string): Promise<boolean> {
  const dir = keptSpecDir(repoRoot);
  try {
    await mkdir(dir, { recursive: true });
    return true;
  } catch (err) {
    trace(`plan-kept-spec: cannot create ${dir} (${(err as Error).message})`);
    return false;
  }
}

/**
 * Write the drafted spec before the create and return its path, or `undefined`
 * when the bytes could not be kept (traced). The caller keeps filing either way: a
 * filing that could not keep is still a filing, and the report says so. When the
 * public title was scrubbed, `recoveryTitle` keeps the raw lookup identity separate
 * from the title stored for display.
 */
export async function writeKeptSpec(
  repoRoot: string,
  title: string,
  spec: string,
  suffix: string,
  recoveryTitle?: string,
): Promise<string | undefined> {
  if (!(await ensureDir(repoRoot))) return undefined;
  const file = join(keptSpecDir(repoRoot), `${slugOf(recoveryTitle ?? title)}-${suffix}.json`);
  const payload: KeptFile = {
    v: 1,
    title,
    spec,
    writtenAt: Date.now(),
    ...(recoveryTitle !== undefined && recoveryTitle !== title ? { recoveryTitle } : {}),
  };
  try {
    await writeFile(file, JSON.stringify(payload));
    // The kept file must EXIST before the path is named: a report that points at a
    // file the write never produced is the false promise this module exists to
    // remove, and a caller has no way to tell the two apart. So the name is
    // returned only after the bytes landed.
    return (await stat(file)) ? file : undefined;
  } catch (err) {
    trace(`plan-kept-spec: write failed (${(err as Error).message})`);
    await rm(file, { force: true }).catch(() => undefined);
    return undefined;
  } finally {
    // Best-effort hygiene, never a reason to refuse the kept file.
    await ensureGitExclude(repoRoot, [`${DROPPED_ARTIFACT_DIR}/`]);
  }
}

/**
 * The marker naming a filing that is in flight. It carries no spec bytes — the
 * kept file does — so a reader can tell "a filing of this title is running" from
 * "a filing of this title left bytes behind" without opening either. Per-run
 * suffix included, for the same reason the kept file is per-run.
 *
 * Answers whether the marker is ON DISK, not whether the call returned: a kept-spec
 * rerun files only behind its marker, so a caller that could not write one must not
 * file unguarded — that is the concurrent duplicate the marker exists to refuse.
 */
export async function writeKeptClaim(
  repoRoot: string,
  suffix: string,
  info: { title: string; at: string },
): Promise<boolean> {
  if (!(await ensureDir(repoRoot))) return false;
  const file = join(keptSpecDir(repoRoot), claimName(info.title, suffix));
  try {
    await writeFile(file, JSON.stringify({ v: 1, ...info }));
    // The name is reported as written only after the bytes landed, the way
    // `writeKeptSpec` returns its path: a caller files behind this marker, and a
    // marker the write never produced is an unguarded filing.
    await stat(file);
    return true;
  } catch (err) {
    trace(`plan-kept-spec: claim marker not written (${(err as Error).message})`);
    return false;
  }
}

/**
 * The name of one filing's claim marker.
 *
 * ONE function writes the name and one removes it, so a filing can always clear its
 * own marker: the slug rule is the kept file's slug rule, and the `claim-` prefix is
 * what `findKeptSpec` skips by name.
 */
export function claimName(title: string, suffix: string): string {
  return `claim-${slugOf(title)}-${suffix}.json`;
}

/** The name prefix every claim marker carries — `findKeptSpec` skips rows by it. */
export const CLAIM_PREFIX = "claim-";

/** A title → a filename slug; exported so a reader of a kept name can name it back. */
export function keptSlug(title: string): string {
  return slugOf(title);
}

/**
 * How many kept files one lookup may open, counting from the newest.
 *
 * The candidate list is ordered by mtime and each row is opened to compare its stored
 * title, so the cost of a lookup is the number of rows sharing this slug prefix — and the
 * prefix is a 48-character truncation, not an identity. A single slug therefore addresses
 * every title that shares its first 48 characters, and an old, half-cleaned kept directory
 * turns one confirm into an unbounded number of opens with no constant anywhere to bound
 * it. Counting from the NEWEST is what keeps the bound cheap to pay: the ordinary case is
 * one kept file for this title, and the newest rows are where the draft that just failed
 * lives.
 */
export const FIND_KEPT_SPEC_MAX_READS = 100;

/** The reader a kept-spec lookup opens files through — injectable so a bound is assertable. */
export type KeptSpecReader = (file: string) => Promise<string>;

// Bun's ESM namespaces are immutable, so the bound cannot be observed by patching
// node:fs/promises. The read goes through this seam instead, which defaults to the real
// filesystem (the FsOps-style DI the plan seams module uses for the same reason).
let _readFileOverride: KeptSpecReader | null = null;

/** Read the injected kept-file reader (or the real one). */
export function getKeptSpecReader(): KeptSpecReader {
  return _readFileOverride ?? ((file: string) => readFile(file, "utf8"));
}

/** Set a kept-file reader for the next lookup (tests). Pass `null` to clear. */
export function setKeptSpecReader(fn: KeptSpecReader | null): void {
  _readFileOverride = fn;
}

/** Remove a filing's own kept file once the create landed. Best-effort. */
export async function discardKeptSpec(file: string): Promise<void> {
  await discardKeptArtifact(file);
}

/**
 * Remove one file this directory holds. Best-effort, and the ONLY remover here: a
 * caller resolves the name it wants gone and hands the path over, so nothing outside
 * this module reaches into the directory with its own `rm`.
 */
export async function discardKeptArtifact(file: string): Promise<boolean> {
  try {
    await rm(file);
    return !(await stat(file).then(
      () => true,
      () => false,
    ));
  } catch {
    return false;
  }
}

/**
 * The kept file a rerun of this title should file, or `undefined`.
 *
 * The name carries the run suffix, so a lookup is a directory scan for the slug:
 * the newest kept draft of the same title is the one the failed filing wrote, and
 * "newest" is decided by mtime because the suffix's tail is random.
 *
 * The slug is a TRUNCATION (`slugOf` cuts at 48 characters), so it is a candidate filter
 * and never an identity: two long titles sharing their first 48 slug characters share a
 * prefix, and a scan that stopped at the prefix would hand a confirm of plan A the bytes
 * plan B kept — a wrong, public, irreversible filing. So candidates are walked NEWEST
 * FIRST and each is opened: the one whose STORED `title` or `recoveryTitle` is the
 * title asked for is the answer, and every other row is left EXACTLY as it was on disk
 * (it belongs to the other plan). When no candidate carries this identity the answer
 * is `undefined`.
 *
 * A claim marker is skipped BY NAME, not by opening it: markers live in this same
 * directory, end in `.json`, and carry the same slug a filing of that title wrote.
 * A scan that considered one would either answer "nothing was kept" for a title that
 * has a kept file, or hand the caller a row with no spec in it — the two shapes of
 * the same defect. `slugOf` can also make a kept file's name and a marker's name
 * collide at the prefix, so the prefix is the only rule that separates them.
 *
 * At most {@link FIND_KEPT_SPEC_MAX_READS} candidates are OPENED, newest first, so the
 * work one lookup can be made to do has a ceiling. The `stat` that orders the list is not
 * one of them: the ordering cannot be decided without the mtimes, so it is not the cost
 * the bound exists to bound. A scan that hits the ceiling TRACES it: the caller cannot
 * tell "nothing was kept" from "the scan stopped short", and reads the first — rerunning
 * an investigation or filing a duplicate — so the truncation is the one outcome the caller
 * has to be able to see in the log.
 */
export async function findKeptSpec(repoRoot: string, title: string): Promise<string | undefined> {
  const dir = keptSpecDir(repoRoot);
  const names = await readdir(dir).catch(() => [] as string[]);
  const prefix = `${slugOf(title)}-`;
  const candidates: { file: string; mtimeMs: number }[] = [];
  for (const name of names) {
    if (
      !name.startsWith(prefix) ||
      !name.endsWith(".json") ||
      name.includes(".claimed.") ||
      name.startsWith(CLAIM_PREFIX)
    ) {
      continue;
    }
    const file = join(dir, name);
    const mtimeMs = (await stat(file).catch(() => undefined))?.mtimeMs;
    if (mtimeMs === undefined) continue;
    candidates.push({ file, mtimeMs });
  }
  // Newest first: the ordinary case (one kept file for this title) answers on the first
  // row, and a slug collision takes the most recent draft of the RIGHT title.
  candidates.sort((x, y) => y.mtimeMs - x.mtimeMs);
  if (candidates.length > FIND_KEPT_SPEC_MAX_READS) {
    trace(
      `plan-kept-spec: scan of ${dir} truncated at the read bound — ${String(candidates.length)} candidates for one slug, ${String(FIND_KEPT_SPEC_MAX_READS)} opened`,
    );
  }
  for (const candidate of candidates.slice(0, FIND_KEPT_SPEC_MAX_READS)) {
    if (await keptFileHoldsTitle(candidate.file, title)) return candidate.file;
  }
  return undefined;
}

/**
 * Does this kept file hold the title asked for?
 *
 * The comparison is on the stored `title` or `recoveryTitle` field, never on the name
 * (whose slug is truncated). A row that cannot be read or parsed is not this title's
 * kept spec, and the file is never touched here — so a collision leaves the OTHER
 * plan's bytes on disk for that plan's own rerun.
 */
async function keptFileHoldsTitle(file: string, title: string): Promise<boolean> {
  try {
    const parsed = JSON.parse(await getKeptSpecReader()(file)) as Partial<KeptFile>;
    return parsed.v === 1 && (parsed.title === title || parsed.recoveryTitle === title);
  } catch {
    return false;
  }
}

/**
 * The most recent kept spec for this title, CLAIMED (renamed away) so exactly one
 * rerun can file it. `undefined` when nothing is kept, or the file is not a
 * well-formed kept spec for THIS title — a file that is not one is no kept spec, and
 * the caller runs the pipeline as it did before.
 *
 * When a `title` is given it is re-checked on the CLAIMED bytes' `title` or
 * `recoveryTitle` — the name is a truncation, and this is the seam that actually
 * consumes the file. A mismatch is put back under the name it had (the claim rename
 * must not consume a file that belongs to
 * the other plan) and answered `undefined`. So is a file whose bytes are not a kept
 * spec at all: nothing can ever file it, and the bytes are the last trace of the filing
 * that wrote them, so a refusal never removes them.
 */
export async function claimKeptSpec(
  file: string,
  title?: string,
): Promise<{ title: string; spec: string; recoveryTitle?: string } | undefined> {
  const claimed = `${file}.claimed.${planRunSuffix()}`;
  try {
    await rename(file, claimed);
  } catch {
    return undefined;
  }
  let restore = false;
  // A file whose bytes are not a kept spec is refused, but it is not consumed: no confirm
  // can ever file it and nothing else removes it, so the claim rename is undone rather
  // than the copy removed. Both the shape check and the read that feeds it decide this —
  // bytes that cannot be parsed at all are exactly the corrupt rows this is for.
  let refuseButKeep = false;
  try {
    const parsed = JSON.parse(await getKeptSpecReader()(claimed)) as Partial<KeptFile>;
    if (
      parsed.v !== 1 ||
      typeof parsed.spec !== "string" ||
      typeof parsed.title !== "string" ||
      (parsed.recoveryTitle !== undefined && typeof parsed.recoveryTitle !== "string")
    ) {
      trace(`plan-kept-spec: ${file} is not a kept spec — ignored`);
      refuseButKeep = true;
      return undefined;
    }
    if (title !== undefined && parsed.title !== title && parsed.recoveryTitle !== title) {
      // The slug collided, not the title: this is the OTHER plan's kept spec, so it
      // goes back where it was for that plan's own rerun.
      trace(`plan-kept-spec: ${file} is kept for a different title — left for its own filing`);
      restore = true;
      return undefined;
    }
    return {
      title: parsed.title,
      spec: parsed.spec,
      ...(parsed.recoveryTitle !== undefined ? { recoveryTitle: parsed.recoveryTitle } : {}),
    };
  } catch (err) {
    trace(`plan-kept-spec: ${file} unreadable (${(err as Error).message})`);
    refuseButKeep = true;
    return undefined;
  } finally {
    if (restore || refuseButKeep) {
      // Either the bytes belong to the other plan, or they belong to no plan anyone can
      // file — in both cases the claim must not consume them.
      await rename(claimed, file).catch(() => undefined);
    } else {
      // The bytes were read for THIS title, or refused because this title is not what
      // they hold: the rerun has consumed this file and a second confirm must not find
      // it again.
      await rm(claimed, { force: true }).catch(() => undefined);
    }
  }
}
