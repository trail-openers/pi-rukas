#!/usr/bin/env bun
/**
 * A kept-spec lookup opens a bounded number of files, and the bound is a fixture fact.
 *
 * The name a lookup scans for is a 48-character truncation (`slugOf`), so one slug can
 * address arbitrarily many rows: every title sharing its first 48 slug characters writes
 * the same prefix, and the rows a filing leaves behind when its create is refused are
 * removed only by the filing that lands. An unbounded scan turns one confirm into a read
 * of every row that ever collided, and nothing in the module says how many that may be.
 *
 * So `findKeptSpec` opens at most {@link FIND_KEPT_SPEC_MAX_READS} candidates, newest
 * first. The count is observable because the read goes through a seam
 * ({@link setKeptSpecReader}) rather than straight to `node:fs/promises`: Bun's ESM
 * namespaces cannot be patched, so without the seam the bound could not be counted and a
 * mutant that dropped it would pass.
 *
 * The `stat` that orders the list sits deliberately outside the count — the ordering
 * cannot be decided without every mtime — which is why the rows assert opens. A claim
 * marker is skipped by NAME, so markers cost neither opens nor slots; that is the other
 * half of why a bound this small is affordable.
 */
import { mkdir, mkdtemp, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLAIM_PREFIX,
  FIND_KEPT_SPEC_MAX_READS,
  claimName,
  findKeptSpec,
  getKeptSpecReader,
  keptSlug,
  keptSpecDir,
  setKeptSpecReader,
  writeKeptClaim,
} from "../src/plan-kept-spec.ts";
import { classifyPlanType, planTitle } from "../src/plan-types.ts";

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

/**
 * A long title whose slug is cut at the 48-character cap. The tail past the cap is what
 * distinguishes one fixture title from another, so every row here shares one prefix.
 */
function titleOf(tail: string): string {
  const descriptor = `add the kept spec rerun gate to the plan filing seam ${tail}`;
  return planTitle(descriptor, classifyPlanType(descriptor, undefined));
}

/** The shared 48-character slug every fixture row carries. */
const SLUG = keptSlug(titleOf("alpha one"));

/** The title the lookup asks for — present in the fixture, but the oldest row. */
const MATCHED = titleOf("zulu the one whose title matches");

/** The name `writeKeptSpec` would give a row of this title and this run suffix. */
function keptFileName(title: string, suffix: string): string {
  return `${keptSlug(title)}-${suffix}.json`;
}

/**
 * One kept row whose STORED title is not the one the lookup asks for. Written by name, in
 * the shape `writeKeptSpec` writes, so the inventory is a fixture fact rather than
 * whatever the directory happened to hold.
 */
async function writeForeignRow(dir: string, title: string, suffix: string, ageMs: number) {
  const file = join(dir, keptFileName(title, suffix));
  await writeFile(file, JSON.stringify({ v: 1, title, spec: `x-${suffix}`, writtenAt: 1 }));
  const at = new Date(Date.now() - ageMs);
  await utimes(file, at, new Date(at.getTime() + 1));
  return file;
}

/** The opens the reader seam recorded since it was installed. */
interface OpenLog {
  files: string[];
  /** How many opened rows were claim markers — a marker must never be opened at all. */
  markerOpens: number;
}

/** Install the counting reader and hand back its log. */
function countOpens(): OpenLog {
  const log: OpenLog = { files: [], markerOpens: 0 };
  setKeptSpecReader(async (file: string) => {
    log.files.push(file);
    if (file.slice(file.lastIndexOf("/") + 1).startsWith(CLAIM_PREFIX)) log.markerOpens += 1;
    const { readFile } = await import("node:fs/promises");
    return readFile(file, "utf8");
  });
  return log;
}

/**
 * The same scan with no bound — the fixture's own proof that a row sits past the bound.
 *
 * A row that asserts "not found" has to know the row was reachable at all, or it passes on
 * a fixture that never held the match. This is that reachability check: it is not the
 * production path, and the production rows still assert what the bounded scan answers.
 */
async function findKeptSpecUnbounded(title: string, dir: string): Promise<string | undefined> {
  const names = await readdir(dir);
  const prefix = `${SLUG}-`;
  const rows: { file: string; mtimeMs: number }[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(".json") || name.startsWith(CLAIM_PREFIX)) {
      continue;
    }
    const file = join(dir, name);
    const st = await stat(file).catch(() => undefined);
    if (st === undefined) continue;
    rows.push({ file, mtimeMs: st.mtimeMs });
  }
  rows.sort((x, y) => y.mtimeMs - x.mtimeMs);
  const reader = getKeptSpecReader();
  for (const row of rows) {
    try {
      const parsed = JSON.parse(await reader(row.file)) as { title?: unknown };
      if (parsed.title === title) return row.file;
    } catch {
      // A row the fixture cannot read is not the match.
    }
  }
  return undefined;
}

async function scratch(label: string): Promise<string> {
  return mkdtemp(`${tmpdir()}/plan-kept-bound-${label}-`);
}

/** The fixture both bound rows write: N foreign kept rows, M markers, one matching row. */
const N_FOREIGN = 120;
const M_MARKERS = 30;

async function buildFixture(label: string): Promise<{ repo: string; dir: string; matchFile: string }> {
  const repo = await scratch(label);
  const dir = keptSpecDir(repo);
  await mkdir(dir, { recursive: true });
  for (let i = 0; i < N_FOREIGN; i++) {
    await writeForeignRow(dir, titleOf(`foreign row ${i} of the collision set`), `f${i}`, (i + 1) * 60_000);
  }
  for (let i = 0; i < M_MARKERS; i++) {
    const markerTitle = titleOf(`marker row ${i} of the collision set`);
    const wrote = await writeKeptClaim(repo, `m${i}`, {
      title: markerTitle,
      at: new Date().toISOString(),
    });
    assert(wrote, `fixture: claim marker ${i} written`);
    // Distinct, ordered mtimes for the markers too, so the fixture's ordering is a fact.
    const at = new Date(Date.now() - (M_MARKERS - i) * 1_000);
    await utimes(join(dir, claimName(markerTitle, `m${i}`)), at, new Date(at.getTime() + 1));
  }
  const matchFile = join(dir, keptFileName(MATCHED, "matched"));
  return { repo, dir, matchFile };
}

/** Assert the directory holds exactly what the fixture wrote, before any lookup runs. */
async function assertInventory(dir: string, matchWritten: boolean): Promise<void> {
  const inventory = await readdir(dir);
  assert(
    inventory.length === N_FOREIGN + M_MARKERS + (matchWritten ? 1 : 0),
    `row: fixture inventory is ${String(N_FOREIGN)} kept rows + ${String(M_MARKERS)} markers${matchWritten ? " + the match" : ""} (${String(inventory.length)} entries)`,
  );
  assert(
    inventory.filter((n) => !n.startsWith(CLAIM_PREFIX) && n.endsWith(".json")).length ===
      N_FOREIGN + (matchWritten ? 1 : 0),
    "row: and only the kept rows are candidates for the scan",
  );
}

{
  // The bound row: the matching kept file is the OLDEST candidate, so reaching it costs a
  // read of every foreign row. The bound stops the scan short of it.
  const { repo, dir, matchFile } = await buildFixture("bound");
  await writeFile(matchFile, JSON.stringify({ v: 1, title: MATCHED, spec: "the bytes", writtenAt: 1 }));
  const stale = new Date(Date.now() - (N_FOREIGN + M_MARKERS + 2) * 60_000);
  await utimes(matchFile, stale, stale);

  await assertInventory(dir, true);

  // The precondition the bound needs: with every foreign row opened the match is the last
  // row the scan would reach. Without it this row would pass on a fixture whose match sat
  // early, and the bound would go unobserved.
  const probe = countOpens();
  const reachable = await findKeptSpecUnbounded(MATCHED, dir);
  setKeptSpecReader(null);
  assert(
    reachable === matchFile,
    `row: the match is on disk and holds the title (reached only after ${String(probe.files.length)} opens)`,
  );
  assert(
    probe.files.length > FIND_KEPT_SPEC_MAX_READS,
    `row: it sits past the bound — ${String(probe.files.length)} rows must be opened to reach it, the constant is ${String(FIND_KEPT_SPEC_MAX_READS)}`,
  );

  const log = countOpens();
  const found = await findKeptSpec(repo, MATCHED);
  setKeptSpecReader(null);

  assert(
    log.files.length <= FIND_KEPT_SPEC_MAX_READS,
    `row: the lookup opened at most FIND_KEPT_SPEC_MAX_READS=${String(FIND_KEPT_SPEC_MAX_READS)} candidates (${String(log.files.length)} opens)`,
  );
  assert(
    log.markerOpens === 0,
    `row: no claim marker was opened (${String(log.markerOpens)}) — markers are skipped by name and never consume a slot`,
  );
  assert(
    found === undefined,
    `row: a match past the bound is not found — the bound is a ceiling, not a slow path (${String(found)})`,
  );
}

{
  // The bound must not cost the ordinary case: the same fixture bulk, and a matching row
  // that is the NEWEST candidate, still answers — for one open.
  const { repo, dir, matchFile } = await buildFixture("found");
  // No utimes here: a freshly written row is the newest, which is the ordinary case.
  await writeFile(matchFile, JSON.stringify({ v: 1, title: MATCHED, spec: "the bytes", writtenAt: 1 }));

  await assertInventory(dir, true);

  const log = countOpens();
  const found = await findKeptSpec(repo, MATCHED);
  setKeptSpecReader(null);

  assert(found === matchFile, `row: a match inside the bound is still found (${String(found)})`);
  assert(
    log.files.length === 1,
    `row: newest-first ordering pays one open for it (${String(log.files.length)})`,
  );
  assert(
    log.files[0] === matchFile,
    `row: and the opened file is the match (${String(log.files[0])})`,
  );
  assert(
    log.markerOpens === 0,
    `row: and it reached the match without opening a marker (${String(log.markerOpens)})`,
  );
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
