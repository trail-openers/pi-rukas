#!/usr/bin/env bun
/**
 * #2940 second micro-fix (F2) — a kept spec is claimed only for the TITLE it was kept
 * for.
 *
 * The final review reproduced this: `findKeptSpec`/`claimKeptSpec` identified a kept
 * spec by the 48-char slug prefix and the newest mtime WITHOUT comparing the stored
 * `title`. Two long titles that share their first 48 slug characters therefore collide,
 * and a confirm of plan A filed plan B's kept bytes — public, irreversible, wrong
 * content. So a candidate whose stored title is not the title asked for is NOT kept for
 * this title: it is put back (it belongs to the other plan) and the scan moves on to the
 * next newest candidate, else answers `undefined`.
 *
 * Rows: two titles with the same 48-char prefix, both filings failed, so two kept files
 * exist. Each confirm files ITS OWN bytes. And a confirm of a title that merely
 * COLLIDES — whose own kept file does not exist — files NOTHING and leaves the other
 * plan's file on disk.
 *
 * The same truncation runs through the claim markers in that directory, so the marker rows
 * live here too: a marker whose stored title is absent blocks on its name, and its name is
 * the shared slug. It blocks only the plan whose bytes are on disk behind it, and only
 * while it is fresh — aged against the exported window rather than a restated number.
 */
import { mkdtemp, readdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirmVerbatim } from "../src/plan-confirm.ts";
import type { Forge } from "../src/forge.ts";
import {
  CLAIM_PREFIX,
  keptSlug,
  keptSpecDir,
  writeKeptSpec,
} from "../src/plan-kept-spec.ts";
import { RECENT_KEPT_CLAIM_MS } from "../src/plan-kept-filing.ts";
import { fileIssue, setPlanForge } from "../src/plan-filing.ts";
import { phase5FilingFailure } from "../src/plan-phase5.ts";
import { type PlanDriverInput, classifyPlanType, planTitle } from "../src/plan-types.ts";
import { FILING_ROOT, installOfflineVipuneStub } from "./plan-test-stubs.ts";

installOfflineVipuneStub();

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

/** Two descriptors whose derived titles share their first 48 slug characters. */
const PREFIX = "add the kept spec rerun gate to the plan filing seam";
const DESC_A = `${PREFIX} alpha and record the alpha outcome in the report`;
const DESC_B = `${PREFIX} beta and record the beta outcome in the report`;

function titleOf(desc: string): string {
  return planTitle(desc, classifyPlanType(desc, undefined));
}

/** The forge stub: records every create and can be told to fail. */
function stubForge() {
  const created: { title: string; body: string }[] = [];
  const forge = {
    issueCreate: (title: string, body: string) => {
      created.push({ title, body });
      return Promise.reject(new Error("glab: create refused by the proxy 403"));
    },
    issueComment: () => Promise.resolve("https://github.com/t/t/issues/1#note_1"),
    labelList: () => Promise.resolve({ names: ["auto-filed"], truncated: false }),
  } as unknown as Forge;
  return { forge, created };
}

const timings = () => [];
function gitState(repo: string) {
  return { head: "0".repeat(40), defaultBranch: "main", cacheDir: `${repo}/.plan-cache` } as never;
}
function cacheInputs(desc: string) {
  return { type: "feature", descriptor: desc, keySha: "0".repeat(40) } as never;
}
function confirmInput(desc: string): PlanDriverInput {
  return {
    descriptor: desc,
    dryRun: false,
    reviewedDigest: "0".repeat(64),
  } as unknown as PlanDriverInput;
}
async function scratch(): Promise<string> {
  return mkdtemp(`${tmpdir()}/plan-kept-title-`);
}

// The precondition the defect needs: the two titles collide on the 48-char slug.
{
  const a = keptSlug(titleOf(DESC_A));
  const b = keptSlug(titleOf(DESC_B));
  assert(a.length === 48 && b.length === 48, `both slugs are at the 48-char cap (${a.length}, ${b.length})`);
  assert(a === b, `the two titles share one 48-char slug (a=${a} b=${b})`);
  assert(titleOf(DESC_A) !== titleOf(DESC_B), "yet the titles themselves differ");
}

{
  // Two kept files, one per plan, both creations refused. A confirm of A must file A's
  // bytes and a confirm of B must file B's — never the newest file with a matching slug.
  const repo = await scratch();
  const { forge, created } = stubForge();
  setPlanForge(() => Promise.resolve(forge));
  const titleA = titleOf(DESC_A);
  const titleB = titleOf(DESC_B);
  const keptA = await writeKeptSpec(repo, titleA, "A-MARKER-TEXT the alpha draft", "runA");
  const keptB = await writeKeptSpec(repo, titleB, "B-MARKER-TEXT the beta draft", "runB");
  assert(keptA !== undefined && keptB !== undefined, "both kept files exist before the confirms");
  assert(
    keptA !== undefined && keptB !== undefined && keptA !== keptB,
    "and they are two different files (the slug is the same, the suffix differs)",
  );

  const a = await confirmVerbatim(gitState(repo), cacheInputs(DESC_A), confirmInput(DESC_A), repo, timings);
  const mineA = created.filter((c) => c.body.includes("A-MARKER-TEXT"));
  assert(
    mineA.length === 1,
    `row f2-a: a confirm of A filed A's bytes exactly once (${created.length} creates, ${mineA.length} with A's text)`,
  );
  assert(
    created.every((c) => !c.body.includes("B-MARKER-TEXT")) &&
      created.every((c) => !c.body.includes("BETA") && !c.body.toLowerCase().includes("beta draft")),
    `row f2-a: no create carried B's bytes (${created.map((c) => c.body.slice(0, 16)).join(" | ")})`,
  );
  assert(
    a.result?.filingFailure !== undefined,
    `row f2-a: the refused create is reported (got ${String(a.result?.filingFailure?.reason)})`,
  );

  const b = await confirmVerbatim(gitState(repo), cacheInputs(DESC_B), confirmInput(DESC_B), repo, timings);
  const mineB = created.filter((c) => c.body.includes("B-MARKER-TEXT"));
  assert(
    mineB.length === 1,
    `row f2-b: a confirm of B filed B's bytes exactly once (${created.length} creates, ${mineB.length} with B's text)`,
  );
  assert(
    b.result?.filingFailure !== undefined,
    `row f2-b: B's refused create is reported (got ${String(b.result?.filingFailure?.reason)})`,
  );
  assert(
    created.filter((c) => c.body.includes("A-MARKER-TEXT")).length === 1,
    "row f2-b: and A's bytes were not filed a second time by B's confirm",
  );
  setPlanForge(null);
}

{
  // The load-bearing collision row: only the OTHER plan's kept file exists. A confirm of
  // this title files NOTHING (nothing was kept for it) and must not consume, refuse or
  // remove the other plan's file — those bytes are that filing's recovery.
  const repo = await scratch();
  const { forge, created } = stubForge();
  setPlanForge(() => Promise.resolve(forge));
  const titleB = titleOf(DESC_B);
  const keptB = await writeKeptSpec(repo, titleB, "B-MARKER-TEXT the beta draft", "runB");
  assert(keptB !== undefined, "row f2-c: B's kept file exists; A's does not");

  const a = await confirmVerbatim(gitState(repo), cacheInputs(DESC_A), confirmInput(DESC_A), repo, timings);
  assert(
    created.length === 0,
    `row f2-c: a confirm of a merely-colliding title filed NOTHING (${created.length})`,
  );
  assert(
    a.result === undefined || a.result.issueUrl === undefined,
    "row f2-c: and it reports no filed issue",
  );
  const names = await readdir(keptSpecDir(repo));
  const survivors = names.filter((n) => !n.startsWith(CLAIM_PREFIX));
  assert(
    survivors.length === 1,
    `row f2-c: the OTHER plan's kept file is still on disk (${names.join(", ")})`,
  );
  // The survivor must still be B's, unread and unconsumed.
  setPlanForge(null);
  const { forge: forge2, created: created2 } = stubForge();
  setPlanForge(() => Promise.resolve(forge2));
  const b = await confirmVerbatim(gitState(repo), cacheInputs(DESC_B), confirmInput(DESC_B), repo, timings);
  assert(
    created2.some((c) => c.body.includes("B-MARKER-TEXT")),
    `row f2-c: B's own confirm still files its bytes afterwards (${created2.length})`,
  );
  assert(
    b.result?.filingFailure !== undefined,
    `row f2-c: B's filing reports its refused create (got ${String(b.result?.filingFailure?.reason)})`,
  );
  setPlanForge(null);
}

// -------------------- a title-less claim marker blocks only the title its own name digests

// The marker scan is a second identity question in the same directory: `keptClaimInFlight`
// takes every row whose NAME starts with this title's claim prefix, and the name is built
// from the truncated slug. So the marker's stored `title` is the only thing that can tell
// two plans apart, and a marker that carries none identifies its title by name alone —
// which every slug-sharing title does.

/** The name `writeKeptClaim` gives a marker of this title and run suffix. */
function markerFileName(title: string, suffix: string): string {
  return `${CLAIM_PREFIX}${keptSlug(title)}-${suffix}.json`;
}

/** Age a fixture row so its age is a fixture fact rather than the suite's clock. */
async function ageRow(file: string, ageMs: number): Promise<void> {
  const at = new Date(Date.now() - ageMs);
  await utimes(file, at, new Date(at.getTime() + 1));
}

/** A claim marker, written by name. Without a title it is the shape an interrupted writer leaves. */
async function writeMarker(
  repo: string,
  title: string,
  suffix: string,
  storedTitle?: string,
): Promise<string> {
  const dir = keptSpecDir(repo);
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(dir, { recursive: true });
  const file = join(dir, markerFileName(title, suffix));
  await writeFile(
    file,
    JSON.stringify({
      v: 1,
      ...(storedTitle === undefined ? {} : { title: storedTitle }),
      at: new Date().toISOString(),
    }),
  );
  return file;
}

{
  // A row whose stored title names a THIRD plan blocks neither of the two that share its
  // slug: the name is the only thing they have in common, and the name is a truncation.
  const repo = await scratch();
  const dir = keptSpecDir(repo);
  const titleA = titleOf(DESC_A);
  const { forge, created } = stubForge();
  setPlanForge(() => Promise.resolve(forge));
  const keptB = await writeKeptSpec(repo, titleOf(DESC_B), "B-MARKER-TEXT the beta draft", "runB");
  assert(keptB !== undefined, "row t-a: B's kept file exists before the confirm");
  await writeMarker(repo, titleA, "other", titleOf(`${PREFIX} gamma and record the gamma outcome`));
  assert(
    (await readdir(dir)).filter((n) => !n.startsWith(CLAIM_PREFIX)).length === 1,
    "row t-a: and the directory holds exactly B's kept row plus that marker",
  );

  const b = await confirmVerbatim(gitState(repo), cacheInputs(DESC_B), confirmInput(DESC_B), repo, timings);
  assert(
    created.filter((c) => c.body.includes("B-MARKER-TEXT")).length === 1,
    `row t-a: a marker naming another plan did not block this filing (${created.length} creates)`,
  );
  assert(
    b.result?.filingFailure !== undefined,
    `row t-a: and B's confirm answered its own refused filing (got ${String(b.result?.filingFailure?.reason)})`,
  );

  // And the same is true of A: the row sits in A's directory and names neither plan.
  const a = await confirmVerbatim(gitState(repo), cacheInputs(DESC_A), confirmInput(DESC_A), repo, timings);
  setPlanForge(null);
  assert(
    created.length === 1,
    `row t-a: and A's confirm reached no create either (${created.length} creates)`,
  );
  assert(
    a.result === undefined || a.result.issueUrl === undefined,
    `row t-a: A reports no filed issue (${String(a.result?.issueUrl)})`,
  );
}

{
  // The name alone is not an identity, in the direction that matters most: a marker written
  // under this title's name whose bytes carry no title at all names no plan, so it blocks on
  // its name only while it is fresh. A plan whose own kept bytes are on disk files them
  // instead of being refused forever by a row nothing can attribute.
  const repo = await scratch();
  const dir = keptSpecDir(repo);
  const { forge, created } = stubForge();
  setPlanForge(() => Promise.resolve(forge));
  const keptB = await writeKeptSpec(repo, titleOf(DESC_B), "B-MARKER-TEXT the beta draft", "runB");
  assert(keptB !== undefined, "row t-b: B's kept file exists before the confirm");
  // Written under A's name, so B's scan meets it: this is the over-block the defect is.
  await writeMarker(repo, titleOf(DESC_A), "notitle");
  assert(
    (await readdir(dir)).filter((n) => n.startsWith(CLAIM_PREFIX)).length === 1,
    "row t-b: and the marker is the only claim row in the directory",
  );

  const b = await confirmVerbatim(gitState(repo), cacheInputs(DESC_B), confirmInput(DESC_B), repo, timings);
  setPlanForge(null);
  assert(
    created.filter((c) => c.body.includes("B-MARKER-TEXT")).length === 1,
    `row t-b: a title-less marker of the colliding plan did not block this filing (${created.length} creates)`,
  );
  assert(
    b.result?.filingFailure?.reason === "create-error",
    `row t-b: B reached the forge and reports its own refused create (got ${String(b.result?.filingFailure?.reason)})`,
  );
}

{
  // The case the defect costs, and the only one a scan can decide on its own: a row that
  // names no title sits in the directory of every plan whose title shares its slug, and it
  // belongs to one of them or to none. While its own writer can still answer for it the
  // scan cannot tell those apart, so it refuses — as an unreadable row does, because a
  // duplicate create is the costlier mistake. What the fix owes the plans that are NOT its
  // owner is the pair below: one marker, written under A's name, must not refuse the filing
  // of a different plan that shares the slug. The two arms age that marker on either side
  // of the window, so the row also pins the window itself against the exported constant
  // rather than a copy of its length.
  const ARMS: { label: string; ageMs: number }[] = [
    { label: "inside the window", ageMs: RECENT_KEPT_CLAIM_MS - 30_000 },
    { label: "past the window", ageMs: RECENT_KEPT_CLAIM_MS + 30_000 },
  ];
  for (const arm of ARMS) {
    const repo = await scratch();
    const { forge, created } = stubForge();
    setPlanForge(() => Promise.resolve(forge));
    const keptB = await writeKeptSpec(repo, titleOf(DESC_B), "B-MARKER-TEXT the beta draft", "runB");
    assert(keptB !== undefined, `row t-c: B's kept file exists (${arm.label})`);
    const marker = await writeMarker(repo, titleOf(DESC_A), "aged");
    await ageRow(marker, arm.ageMs);
    assert(
      (await readdir(keptSpecDir(repo))).filter((n) => n.startsWith(CLAIM_PREFIX)).length === 1,
      `row t-c: the fixture holds that one unattributable row (${arm.label})`,
    );

    const b = await confirmVerbatim(gitState(repo), cacheInputs(DESC_B), confirmInput(DESC_B), repo, timings);
    setPlanForge(null);
    const filed = created.filter((c) => c.body.includes("B-MARKER-TEXT")).length;
    assert(
      filed === 1,
      `row t-c: an unattributable marker ${arm.label} (${String(Math.round(arm.ageMs / 1000))}s) does not refuse another plan's filing (B filed ${String(filed)})`,
    );
    assert(
      b.result?.filingFailure?.reason === "create-error",
      `row t-c: and B reports its own refused create (${String(b.result?.filingFailure?.reason)})`,
    );
  }
}

{
  // The other half of the same rule, and the one a scan cannot reach on its own: the row
  // whose writer can still answer for it. The fixture writes the marker THIS confirm will
  // write — same title, same name — so the filing is refused by a row it owns. That is the
  // duplicate the marker exists to refuse, and the fix must not have loosened it: the
  // refusal comes from the stored title, which is why the row's name alone no longer decides.
  const repo = await scratch();
  const dir = keptSpecDir(repo);
  const titleA = titleOf(DESC_A);
  const { forge, created } = stubForge();
  setPlanForge(() => Promise.resolve(forge));
  const keptA = await writeKeptSpec(repo, titleA, "A-MARKER-TEXT the alpha draft", "runA");
  assert(keptA !== undefined, "row t-d: A's kept file exists before the confirm");
  // A fresh, titled marker under A's own name: the shape the filing's own write leaves.
  await writeMarker(repo, titleA, "own", titleA);
  assert(
    (await readdir(dir)).filter((n) => n.startsWith(CLAIM_PREFIX)).length === 1,
    "row t-d: and the fixture holds that one in-flight row",
  );

  const a = await confirmVerbatim(gitState(repo), cacheInputs(DESC_A), confirmInput(DESC_A), repo, timings);
  setPlanForge(null);
  assert(
    created.length === 0,
    `row t-d: a titled in-flight row still refuses its own plan's filing (${created.length} creates)`,
  );
  assert(
    a.result?.filingFailure?.reason === "filing-in-progress",
    `row t-d: and names the reason (got ${String(a.result?.filingFailure?.reason)})`,
  );
  const survivors = (await readdir(dir)).filter((n) => !n.startsWith(CLAIM_PREFIX));
  assert(
    survivors.length === 1,
    `row t-d: and the refused bytes stay on disk for the run that owns the marker (${survivors.join(", ")})`,
  );
}

{
  // One title-less marker cannot block two unrelated titles that share the slug: each plan
  // is blocked only by rows that name it. Here A's own marker is titled, and B's is not —
  // so A is refused (its own row names it) and B's marker is inert. The shipped "row f2-c"
  // pins the same pair of plans for kept files; this is the marker side of that identity rule.
  const repo = await scratch();
  const dir = keptSpecDir(repo);
  const titleA = titleOf(DESC_A);
  const titleB = titleOf(DESC_B);
  assert(
    keptSlug(titleA) === keptSlug(titleB) && titleA !== titleB,
    "regression-only: row f2-c: the two plans still share the 48-char slug their marker names are built from",
  );
  const { forge, created } = stubForge();
  setPlanForge(() => Promise.resolve(forge));
  const keptA = await writeKeptSpec(repo, titleA, "A-MARKER-TEXT the alpha draft", "runA");
  assert(keptA !== undefined, "regression-only: row f2-c: A's kept file exists");
  const { mkdir, writeFile } = await import("node:fs/promises");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, markerFileName(titleA, "own")),
    JSON.stringify({ v: 1, title: titleA, at: new Date().toISOString() }),
  );
  await writeMarker(repo, titleB, "other");
  assert(
    (await readdir(dir)).filter((n) => n.startsWith(CLAIM_PREFIX)).length === 2,
    "regression-only: row f2-c: and both markers sit in the same directory",
  );

  const a = await confirmVerbatim(gitState(repo), cacheInputs(DESC_A), confirmInput(DESC_A), repo, timings);
  setPlanForge(null);
  assert(
    created.length === 0,
    `regression-only: row f2-c: A is refused by the row that names its own plan (${created.length} creates)`,
  );
  assert(
    a.result?.filingFailure?.reason === "filing-in-progress",
    `regression-only: row f2-c: and the refusal is the in-flight one (got ${String(a.result?.filingFailure?.reason)})`,
  );
}

// fileIssue is the last-mile refusal, before even resolving the forge.
{
  const created: string[] = [];
  let resolves = 0;
  const forge = {
    issueCreate: (title: string) => {
      created.push(title);
      return Promise.resolve({ url: "https://github.com/test/test/issues/1", number: 1 });
    },
  } as unknown as Forge;
  const result = await fileIssue(
    await FILING_ROOT,
    "Bug: Bug",
    "body",
    async () => {
      resolves++;
      return forge;
    },
    {},
    "Bug",
  );
  assert(result.failure?.reason === "stub-title", "a stub title gets the stub-title failure");
  assert(
    result.failure?.detail?.includes("Bug") === true,
    "the refusal detail names the descriptor",
  );
  for (const [title, descriptor] of [
    ["feat: Feature", "Feature"],
    ["chore: Chore", "Chore"],
  ] as const) {
    const refused = await fileIssue(
      await FILING_ROOT,
      title,
      "body",
      async () => forge,
      {},
      descriptor,
    );
    assert(
      refused.failure?.reason === "stub-title" &&
      refused.failure.detail?.includes(descriptor) === true,
      `${descriptor} is refused at the filing seam`,
    );
  }
  assert(created.length === 0 && resolves === 0, "the refusal happens before forge resolution/create");
}

// Phase 5 refuses a stub before dry-run or forge-resolution branches.
{
  const timed = <T>(_phase: string, fn: () => Promise<T>): Promise<T> => fn();
  const args = {
    capReason: undefined,
    title: "Bug: Bug",
    descriptor: "Bug",
    finalBody: "body",
    repoRoot: await FILING_ROOT,
    timed,
  };
  setPlanForge(async () => undefined);
  const dry = await phase5FilingFailure({ ...args, dryRun: true });
  assert(
    dry.filingFailure?.reason === "stub-title",
    `a dry run refuses the stub before filing (got ${String(dry.filingFailure?.reason)})`,
  );
  const unresolved = await phase5FilingFailure({ ...args, dryRun: false });
  assert(
    unresolved.filingFailure?.reason === "stub-title",
    `an unresolved forge cannot mask the stub refusal (got ${String(unresolved.filingFailure?.reason)})`,
  );
  setPlanForge(null);
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
