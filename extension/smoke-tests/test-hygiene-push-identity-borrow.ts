/**
 * test-hygiene-push-identity-borrow.ts — one commit's identity answer never excuses
 * ANOTHER commit's chunk (#2763 AC2, the fail-OPEN direction of the wiring).
 *
 * `test-hygiene-push-identity-production.ts` drives the scan over a range of ONE commit, so
 * the map it hands the patch read holds a single entry and there is no sibling answer to
 * borrow: a range read that asked the map for `<the other commit>` would answer `undefined`
 * for both chunks and stay green. This file builds the range that header names as absent —
 * several commits over the SAME path, with adjacent commits answering OPPOSITELY — so every
 * way of asking the map for somebody else's answer has somewhere to borrow from and shows up
 * as a line the scan either silences or re-reports.
 *
 * The path P holds `line1` plus a line carrying the synthetic term at the destination's tip.
 * c1 reformats it, adding a line the tip lacks: `git diff --no-renames --numstat <tip> <c1>`
 * prints `1 0 P`, so c1 earns NOTHING. c2 drops both added lines: `0 1 P`, ZERO added lines,
 * the only reading that excuses, so c2 earns P. c3 restores the term line and adds one of its
 * own: `1 0 P` again, so P is NOT excusable at c3, and c3's own chunk carries `+<term>` that
 * the scan must report. c4 adds a line at a different path, so its chunk re-emits c3's
 * `+<term>` too — and its own answer, `1 0 P` again, excuses none of it.
 *
 * The dangerous borrow is an EARLIER commit's excuse travelling forward: c2's answer handed
 * to c3 silences the term line c3 genuinely added, and handed to c4 silences the one its own
 * patch re-emits. Both are reproduced at the parser below and asserted to be observable,
 * which is what makes the scan-level rows rows about the per-commit answer rather than about
 * a range that had none to give. The opposite direction — a LATER commit's empty answer — is
 * asserted too, at c2, where git's own bytes make it visible: c2's chunk prints `+REPRINT`
 * (re-emitted from c1) and its own `0 1 P` excuses it, so a scan that lent c3's answer to c2
 * reports a line the destination already holds.
 *
 * Synthetic terms only; the push verb is assembled, never written.
 */

import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execGit } from "../src/git-range.ts";
import { publicTextProblem, resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { parseChunk } from "../src/public-hygiene-chunk.ts";
import { scanCommits } from "../src/public-hygiene-commits.ts";
import { pathsWithAddedLines } from "../src/public-hygiene-identity-reads.ts";
import type { ResolvedSrcs } from "../src/public-hygiene-refspecs.ts";
import { PUSH_SCAN_MAX_BUFFER, PUSH_SCAN_TIMEOUT_MS } from "../src/public-hygiene-scan.ts";
import type { PublishText } from "../src/public-hygiene-types.ts";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { scratchDir } from "./lib/hygiene-denylist-fixture.ts";
import {
  MEASURE_BUFFER,
  PUSH,
  TERM,
  cleanup,
  commitFiles,
  commitOne,
  denyOf,
  git,
  githubUrl,
  listedCommits,
  passThrough,
  remoteHas,
  repo,
  reset,
  transport,
} from "./lib/hygiene-range-rig.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

/** The path the destination holds, the line it holds it with, and the reformat's line. */
const P = "pkg/config.txt";
const OTHER = "docs/notes.md";
const FIRST = "line1";
const REPRINT = "# reformatted";
const NEW = "NEW";

/** The command the scan is told is being run; its words decide the identity destination. */
const pushCommand = (rest = "origin main"): string => ["git", PUSH, rest].join(" ").trim();

/** One `--numstat` row of git's, read between the tip and one commit, at one path. */
const numstatRow = async (
  tip: string,
  commit: string,
  file: string,
): Promise<[string, string, string] | undefined> => {
  const out = await transport(repo, MEASURE_BUFFER)("git", {
    argv: ["diff", "--no-renames", "--numstat", tip, commit, "--"],
  }).then((r) => r.stdout);
  const rows = out
    .trim()
    .split("\n")
    .filter((l) => l !== "")
    .map((row) => row.split("\t"))
    .filter((c) => c.length === 3);
  const hit = rows
    .filter((c) => c[2] === file)
    .map((c) => [c[0] ?? "", c[1] ?? "", c[2] ?? ""] as [string, string, string]);
  return hit.length === 1 ? hit[0] : undefined;
};

/** The added lines of one commit's own chunk, read by production's parser. */
const chunkTexts = async (
  commit: string,
  excused?: ReadonlySet<string>,
): Promise<PublishText[]> => {
  const texts: PublishText[] = [];
  const out = await transport(repo, MEASURE_BUFFER)("git", {
    argv: ["log", "--patch", "--format=", commit, "--not", "--remotes"],
  }).then((r) => r.stdout);
  parseChunk(out, texts, { sha: "", file: "" }, commit, excused);
  return texts;
};

/** The texts of one scan that sit at one path UNDER one commit. */
const at = (texts: readonly PublishText[], file: string, commit: string): PublishText[] =>
  texts.filter((t) => t.location.includes(file) && t.location.includes(commit.slice(0, 9)));

/** How many of a commit's texts at one path carry the term, without naming the term. */
const termCount = (texts: readonly PublishText[], file: string, commit: string): number =>
  at(texts, file, commit).filter((t) => t.text.includes(TERM)).length;

/**
 * The PRODUCTION commit reader on a range this row names by sha.
 *
 * Same threading as the sibling file: the rig's denylist read, its remote URL and its verb
 * all go in, because the tier a reported text is judged under is decided by the denylist the
 * scan was handed. The identity read runs inside this call and its per-commit answers are
 * what the per-commit patch read consults — that hand-off is the thing under test.
 */
const scanRange = (srcs: ResolvedSrcs, exec: ExecFn, command = pushCommand()) => {
  const gitRead = (args: string[]): Promise<string> =>
    execGit(exec, repo, args, { timeout: PUSH_SCAN_TIMEOUT_MS, maxBuffer: PUSH_SCAN_MAX_BUFFER });
  return scanCommits(
    { exec, cwd: repo, command, pushVerb: PUSH, remoteUrl: githubUrl, denylist: denyOf() },
    gitRead,
    srcs,
    ["origin"],
  );
};

/**
 * Judge texts with the production matcher against a scratch list holding this row's term.
 * An empty report and a silenced report look the same from the outside, so the same call has
 * to be able to produce a hit for the text the scan was shown.
 */
async function judge(texts: readonly PublishText[]): Promise<{ location: string; line: number }[]> {
  const dir = scratchDir("hygiene-borrow-");
  const list = path.join(dir, "denylist");
  writeFileSync(list, `${TERM}\n`, "utf8");
  try {
    return await withEnv({ PI_ENSEMBLE_PUBLIC_DENYLIST: list }, async () => {
      resetDenylistCacheForTests();
      const deny = denyOf();
      const hits: { location: string; line: number }[] = [];
      for (const text of texts) {
        const hit = publicTextProblem(text.text, deny, text.generic);
        if (hit?.kind === "denylist") hits.push({ location: text.location, line: hit.line });
      }
      return hits;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The identity answer for one commit, derived the way the production reader derives it:
 * name-only for the differing paths, then numstat for the paths carrying added lines, and the
 * excuse is the difference. Only git's rows and the reader's own row parser are used, so an
 * answer below is git's and not this file's belief about it.
 */
async function gitAnswer(tip: string, commit: string): Promise<ReadonlySet<string>> {
  const differing = (
    await transport(repo, MEASURE_BUFFER)("git", {
      argv: ["diff", "--no-renames", "--name-only", tip, commit, "--"],
    })
  ).stdout
    .trim()
    .split("\n")
    .filter((l) => l !== "");
  if (differing.length === 0)
    throw new Error(
      "PRECONDITION: git answered no differing path, so the whole-tree arm would answer this row",
    );
  const counts = await transport(repo, MEASURE_BUFFER)("git", {
    argv: ["diff", "--no-renames", "--numstat", tip, commit, "--"],
  }).then((r) => r.stdout);
  const added = pathsWithAddedLines(counts);
  if (added === undefined) throw new Error("PRECONDITION: git answered an unreadable numstat");
  return new Set(differing.filter((p) => !added.has(p)));
}

// ── FOUR COMMITS, ONE PATH, ADJACENT ANSWERS THAT DISAGREE. Every commit of the range is read
// in one scan call, so all four answers sit in one map at once — the only condition under
// which one can be handed to another commit's chunk.
{
  await reset();
  await commitOne("kept/seed.txt", `${FIRST}\n`, "chore: the destination holds a clean file");
  await commitFiles(
    [
      [P, `${FIRST}\n${TERM}\n`],
      [OTHER, "note\n"],
    ],
    "chore: the destination holds the term at the path",
  );
  const tip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(tip);
  await commitOne(
    P,
    `${FIRST}\n${TERM}\n${REPRINT}\n`,
    "chore: reformat the file, adding a line the destination lacks",
  );
  const c1 = (await git("rev-parse", "HEAD")).trim();
  await commitOne(P, `${FIRST}\n`, "chore: drop both lines the destination lacks");
  const c2 = (await git("rev-parse", "HEAD")).trim();
  await commitOne(
    P,
    `${FIRST}\n${TERM}\n${NEW}\n`,
    "chore: restore the term and add a line nobody has seen",
  );
  const c3 = (await git("rev-parse", "HEAD")).trim();
  await commitOne(OTHER, "note two\n", "chore: a last commit that never touches the path");
  const c4 = (await git("rev-parse", "HEAD")).trim();

  // (a) PRECONDITIONS — four numstat rows, each one git's own answer, and two answers that
  // disagree at the same path between neighbours.
  const rows = {
    c1: await numstatRow(tip, c1, P),
    c2: await numstatRow(tip, c2, P),
    c3: await numstatRow(tip, c3, P),
    c4: await numstatRow(tip, c4, P),
  };
  assert(
    rows.c1?.[0] === "1" && rows.c1[1] === "0" && rows.c2?.[0] === "0" && rows.c2[1] === "1",
    `PRECONDITION: git counts 1 added / 0 deleted at ${P} for c1 (${JSON.stringify(rows.c1)}) and 0 added / 1 deleted for c2 (${JSON.stringify(rows.c2)}) — neighbours answering oppositely, so c2's excuse is c2's alone`,
  );
  assert(
    rows.c3?.[0] === "1" && rows.c3[1] === "0" && rows.c4?.[0] === "1" && rows.c4[1] === "0",
    `PRECONDITION: git counts 1 added / 0 deleted at ${P} for BOTH c3 (${JSON.stringify(rows.c3)}) and c4 (${JSON.stringify(rows.c4)}), whose predecessor c2 is excused — the two commits whose added lines must survive sit beside the one that earned an excuse`,
  );
  const ans1 = await gitAnswer(tip, c1);
  const ans2 = await gitAnswer(tip, c2);
  const ans3 = await gitAnswer(tip, c3);
  const ans4 = await gitAnswer(tip, c4);
  assert(
    !ans1.has(P) && ans2.has(P) && !ans3.has(P) && !ans4.has(P),
    `PRECONDITION: the four per-commit answers DIFFER where they must at ${P} — c1 ${String(ans1.has(P))}, c2 ${String(ans2.has(P))}, c3 ${String(ans3.has(P))}, c4 ${String(ans4.has(P))} (excused) — no single answer serves this range`,
  );
  // (a2) PRECONDITIONS at the chunk: which commits' own patches carry a term line at the path,
  // measured with the same parser production uses, with and without the commit's own answer.
  const own = {
    c1: await chunkTexts(c1, undefined),
    c2: await chunkTexts(c2, undefined),
    c3: await chunkTexts(c3, undefined),
    c4: await chunkTexts(c4, undefined),
  };
  const exc = {
    c1: at(own.c1, P, c1),
    c2: at(own.c2, P, c2),
    c3: at(own.c3, P, c3),
    c4: at(own.c4, P, c4),
  };
  assert(
    termCount(own.c3, P, c3) === 1 && at(own.c3, P, c3).some((t) => t.text === NEW),
    `PRECONDITION: c3's own patch adds the term line and a line of its own at ${P} (${String(at(own.c3, P, c3).length)} added lines) and its own answer excuses neither`,
  );
  assert(
    termCount(own.c4, P, c4) === 1 && exc.c4.some((t) => t.text === REPRINT),
    `PRECONDITION: c4's chunk re-emits the term line AND the reformat's line at ${P} though it never touched the path (${String(exc.c4.length)} added lines) — the shape the identity read exists for`,
  );
  assert(
    exc.c2.some((t) => t.text === REPRINT) && !exc.c2.some((t) => t.text.includes(TERM)),
    `PRECONDITION: c2's chunk carries the reformat's line at ${P} and no term line (${JSON.stringify(exc.c2.map((t) => t.text))}) — its own excuse has a line to act on, so lending it away is visible`,
  );

  // (b) THE SCAN of all four commits. The term line survives at the two commits git says
  // added it, and is gone at the commit that only re-emitted content the tip holds.
  const listed = await listedCommits([c4]);
  assert(
    listed.length === 4 && [c1, c2, c3, c4].every((x) => listed.includes(x)),
    `PRECONDITION: the scan's own listing of this range is exactly the four commits (${JSON.stringify(listed.map((x) => x.slice(0, 9)))}) — one map, four answers`,
  );
  const scan = await scanRange({ commits: listed }, passThrough as unknown as ExecFn);
  assert(
    scan.problems.length === 0,
    `the four-commit scan completed (${JSON.stringify(scan.problems.map((p) => p.reason.slice(0, 60)))})`,
  );
  assert(
    termCount(scan.texts, P, c3) === 1 && termCount(scan.texts, P, c4) === 1,
    `the production scan reports c3's added term line and c4's re-emitted one, each under its own short sha (${String(termCount(scan.texts, P, c3))} and ${String(termCount(scan.texts, P, c4))}) — an excuse earned at c2 does not travel to either`,
  );
  assert(
    at(scan.texts, P, c2).length === 0,
    `and none of c2's re-emitted lines at the path survives the excuse IT earned (${JSON.stringify(at(scan.texts, P, c2).map((t) => t.text))})`,
  );
  const hits = await judge(scan.texts);
  assert(
    hits.filter((h) => h.location.includes(P) && h.line >= 1).length === 2 &&
      hits.some((h) => h.location.includes(c3.slice(0, 9))) &&
      hits.some((h) => h.location.includes(c4.slice(0, 9))),
    `the production matcher refuses exactly two lines at ${P}, one at each of the two commits that added one (${JSON.stringify(hits.map((h) => h.location))}) — the publish this range describes is refused on its own content`,
  );
  assert(
    !hits.some((h) => h.location.includes(P) && h.location.includes(c2.slice(0, 9))),
    `and the matcher finds nothing at c2, whose tree the destination already held at that path (${JSON.stringify(hits.map((h) => h.location))})`,
  );

  // (c) THE BORROWS, at the unit that would commit them, on the same bytes and the same
  // parser: the only difference is WHICH commit's answer the read claims to hold. Each row
  // says out loud that a mutant of this shape would leave the scan-level row above green.
  const fwd3 = await chunkTexts(c3, ans2);
  assert(
    at(fwd3, P, c3).length === 0,
    `PRECONDITION: c2's excuse handed to c3's chunk silences c3's term line (${String(at(fwd3, P, c3).length)} of ${String(exc.c3.length)} survive) — the scan row above is only a row about the per-commit answer because this borrow is observable`,
  );
  const fwd4 = await chunkTexts(c4, ans2);
  assert(
    at(fwd4, P, c4).length === 0 && at(fwd4, OTHER, c4).length > 0,
    `PRECONDITION: c2's excuse handed to c4's chunk silences every re-emitted line at ${P} (${String(at(fwd4, P, c4).length)} of ${String(exc.c4.length)}) while leaving the path c4 really changed (${String(at(fwd4, OTHER, c4).length)}) — a whole-tree-shaped excuse borrowed forward is invisible outside the path it was earned at`,
  );
  const back2 = await chunkTexts(c2, ans3);
  assert(
    at(back2, P, c2).some((t) => t.text === REPRINT),
    `PRECONDITION: c3's answer handed to c2's chunk re-reports the line the destination holds (${String(at(back2, P, c2).length)} of ${String(exc.c2.length)} survive) — so the scan row asserting NOTHING at c2 is a row about c2's own answer too`,
  );

  await reset();
}

cleanup();
process.exit(exit);
