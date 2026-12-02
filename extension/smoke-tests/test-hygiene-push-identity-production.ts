/**
 * test-hygiene-push-identity-production.ts — the PRODUCTION commit scan applies the
 * identity excuse it computed, and the excuse it did NOT compute reaches the report.
 *
 * `test-hygiene-push-identity.ts` and `test-hygiene-push-identity-answer.ts` pin the rule
 * at its two ends: what the guard reports, and what the identity module DECIDED. Between
 * them sits the wiring, and no row drove it. The scan-level rows assert that no reported
 * text carries a term, which is equally true of a scan that handed the chunk parser no
 * identity answer at all; the pair rows call `parseChunk` directly with a hand-built set,
 * so a scan that never fetched one would not be noticed. Two ways to cut the wiring
 * survive every suite that predates this file:
 *
 *   - `scanCommits` reads the identity answers and never hands them to the patch read —
 *     every re-emitted line of the range is then reported and the push is refused for
 *     content the destination already holds;
 *   - the patch read applies the answer to the WRONG commit, so an answer earned by one
 *     commit silences a sibling that earned nothing.
 *
 * So each block calls the production commit reader — `scanCommits`, the function that owns
 * both reads and the hand-off between them — on a range it names by sha, over a real clone
 * and a real git. Each arm also names the identity read its excuse came from: the
 * whole-tree arm must NOT have consulted the per-path count read (no path differs, so there
 * is nothing to count), and the reported half must have been reached by a scan that asked
 * for an answer at all. A row that could be satisfied by the other arm's answer is not a
 * row about this arm.
 *
 * One arm is deliberately absent. A commit that differs from the destination at one path
 * and re-emits a line at ANOTHER is the per-path shape, but git measures it as one row of
 * `1 0 <differing path>` and no row at all for the re-emitted path — a re-emission is a
 * tree that does not differ, and a tree that does not differ prints no row. Step 2 of
 * `readCommitIdentity` excuses only paths step 1 listed as differing, so the re-emitted path
 * is never offered, and the scan reports it. That is the shipped behaviour of the rule as
 * specified (`0` added is the only reading that excuses), not a wiring fault, and a row
 * asserting the opposite would pin a rule the module does not implement.
 *
 * Synthetic terms only; the push verb is assembled, never written.
 */

import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { publicTextProblem, resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { execGit } from "../src/git-range.ts";
import { scanCommits } from "../src/public-hygiene-commits.ts";
import { parseChunk } from "../src/public-hygiene-chunk.ts";
import {
  RANGE_LIST_SUBCOMMAND,
  RANGE_PATCH_FLAGS,
  RANGE_PATCH_SUBCOMMAND,
} from "../src/public-hygiene-range.ts";
import { PUSH_SCAN_MAX_BUFFER, PUSH_SCAN_TIMEOUT_MS } from "../src/public-hygiene-scan.ts";
import type { ResolvedSrcs } from "../src/public-hygiene-refspecs.ts";
import type { ExecFn } from "../src/worktree.ts";
import type { PublishText } from "../src/public-hygiene-types.ts";
import {
  MEASURE_BUFFER,
  PUSH,
  TERM,
  cleanup,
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
import {
  isNameOnlyRead,
  isNumstatRead,
  isTipRead,
} from "./lib/hygiene-range-identity-argv.ts";
import { withEnv } from "./lib/env-scope.ts";
import { scratchDir } from "./lib/hygiene-denylist-fixture.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

/** The dirty content the destination already holds, and the public content beside it. */
const DIRTY = `endpoint = ${TERM}\n`;
const PUBLIC = "a public line\n";
/** The line the reformatting commit adds, which the restoring patch re-emits as an add. */
const REPRINTED = "# reformatted";

/** The path the destination holds byte for byte, and the added control. */
const HELD = "pkg/config.txt";
const ADDED = "notes/new.md";

/** The command the scan is told is being run; its words decide the identity destination. */
const pushCommand = (rest = "origin main"): string => ["git", PUSH, rest].join(" ").trim();

/** git's answer to "what differs between two trees", by the flag that names the read. */
const treeRows = async (flag: string, tip: string, commit: string): Promise<string[]> =>
  (
    await transport(repo, MEASURE_BUFFER)("git", {
      argv: ["diff", "--no-renames", flag, tip, commit, "--"],
    })
  )
    .stdout.trim()
    .split("\n")
    .filter((l) => l !== "");

/** The chunk git prints for one commit, read at full size. */
const chunkOf = (commit: string): Promise<string> =>
  transport(repo, MEASURE_BUFFER)("git", {
    argv: ["log", "--patch", "--format=", commit, "--not", "--remotes"],
  }).then((r) => r.stdout);

/** The added lines of one commit's own patch, read by production's parser. */
const chunkTexts = async (commit: string, excused?: ReadonlySet<string>): Promise<PublishText[]> => {
  const texts: PublishText[] = [];
  parseChunk(await chunkOf(commit), texts, { sha: "", file: "" }, commit, excused);
  return texts;
};

/** The texts of one scan that sit at one path UNDER one commit. */
const at = (texts: readonly PublishText[], file: string, commit: string): PublishText[] =>
  texts.filter((t) => t.location.includes(file) && t.location.includes(commit.slice(0, 9)));

/** The identity reads a scan issued, recognised by argv shape rather than subcommand. */
function identityRecorder(): {
  exec: ExecFn;
  tip: string[][];
  nameOnly: string[][];
  numstat: string[][];
  patch: string[][];
} {
  const seen = {
    tip: [] as string[][],
    nameOnly: [] as string[][],
    numstat: [] as string[][],
    patch: [] as string[][],
  };
  const forward = passThrough as unknown as ExecFn;
  const exec: ExecFn = (cmd, opts) => {
    const argv = opts?.argv ?? [];
    // Mutually exclusive, because the two tree reads differ by ONE flag: `diff --no-renames
    // --numstat` is not also a name-only read, and a recorder that tested the subcommand
    // rather than the flag would file every count read under the name read. That is exactly
    // how a row would come to assert the per-path answer from a read it never made.
    if (isTipRead(argv)) seen.tip.push([...argv]);
    else if (isNameOnlyRead(argv)) seen.nameOnly.push([...argv]);
    else if (isNumstatRead(argv)) seen.numstat.push([...argv]);
    else if (argv[0] === RANGE_PATCH_SUBCOMMAND && argv.includes(RANGE_PATCH_FLAGS[0])) {
      seen.patch.push([...argv]);
    }
    return forward(cmd, opts);
  };
  return { exec, ...seen };
}

/**
 * Drive the PRODUCTION commit reader — the function that reads the identity answers AND
 * hands them to the per-commit patch read. The srcs are this row's own, so the range it
 * lists is the range it reads, and the chunks whose lines it reports are the chunks named by
 * that listing.
 *
 * The scan's own deps are threaded through it — the rig's denylist read, its remote URL, its
 * verb — rather than a bare `{command, pushVerb}`. The tier a reported text is judged under
 * is decided by the denylist the scan was handed, so a row that ran the matcher over texts
 * the scan never gave a list would be asserting a tier that scan never applied.
 */
const scanRange = (
  srcs: ResolvedSrcs,
  exec: ExecFn,
  command = pushCommand(),
): Promise<{ texts: PublishText[]; problems: { reason: string }[] }> => {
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
 * Judge the texts one scan reported with the production matcher, against a scratch list
 * holding this fixture's own term. A scan that reported a re-emitted line produces a hit;
 * one that silenced it does not. That is the assertion a scan-level "no term" row cannot
 * make alone, because an empty report and a silenced report are indistinguishable from the
 * outside — so the same call also has to produce a hit at the genuinely added path.
 */
async function judge(texts: readonly PublishText[]): Promise<{ location: string; line: number }[]> {
  const dir = scratchDir("hygiene-judge-");
  const list = path.join(dir, "denylist");
  writeFileSync(list, `${TERM}\n`, "utf8");
  try {
    return await withEnv({ PI_ENSEMBLE_PUBLIC_DENYLIST: list }, async () => {
      // The reader caches by path and re-reads on an mtime or size change, so a scratch
      // list written at a fresh path per call needs the cache dropped rather than being
      // answered from an earlier block's file.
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

// ── W. THE WHOLE-TREE ARM, END TO END. The range edits the held file and then restores it
// exactly, touching nothing else, so the restoring commit's tree IS the destination's. The
// name-only read then answers with no path at all and the per-path count read is never
// issued — there is nothing left to count — so no per-path answer exists for this commit and
// only the whole-tree answer can excuse it. The reformatting commit is what makes the row
// non-vacuous: the restoring commit's own patch re-emits its `+` line, so a scan that
// consulted no identity answer reports it and a scan that excused everything hides the
// control below.
{
  await reset();
  await commitOne("kept/seed.txt", PUBLIC, "chore: the destination holds a clean file");
  await commitOne(HELD, `token = ${TERM}\n`, "chore: and the file that carries the term");
  const tip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(tip);
  await commitOne(HELD, `token = ${TERM}\n${REPRINTED}\n`, "chore: reformat the held file, adding a line the destination lacks");
  await commitOne(HELD, `token = ${TERM}\n`, "chore: restore the held file exactly, touching nothing else");
  const restore = (await git("rev-parse", "HEAD")).trim();

  // PRECONDITIONS, from git itself: the trees are equal, and the equality is about content.
  const ownChunk = await chunkTexts(restore, undefined);
  assert(
    ownChunk.some((t) => t.location.includes(HELD)),
    `PRECONDITION: the tip-equal commit's OWN chunk carries added lines at the held path (${JSON.stringify(ownChunk.map((t) => t.location + "|" + t.text))}) — an empty own-patch would make the excuse below prove nothing`,
  );
  const nameRows = await treeRows("--name-only", tip, restore);
  assert(
    nameRows.length === 0,
    `PRECONDITION: the name-only read of tip..restoring commit prints no path at all (${JSON.stringify(nameRows)}) — there is no per-path row for it, so only the WHOLE-TREE answer can excuse it`,
  );
  assert(
    (await git("rev-parse", `${restore}^{tree}`)) === (await git("rev-parse", `${tip}^{tree}`)),
    "PRECONDITION: the restoring commit holds the destination's tree exactly",
  );
  assert(
    (await git("ls-tree", "-r", "--name-only", tip)).trim().split("\n").filter((l) => l !== "").length >= 2,
    "PRECONDITION: and that tree is not empty, so the equality is about content, not two empty trees",
  );

  const rec = identityRecorder();
  const scan = await scanRange({ commits: [restore] }, rec.exec);
  assert(
    scan.problems.length === 0,
    `the commit reader completed (${JSON.stringify(scan.problems.map((p) => p.reason.slice(0, 60)))})`,
  );
  assert(
    at(scan.texts, HELD, restore).length === 0,
    `the production scan reports none of the ${String(ownChunk.filter((t) => t.location.includes(HELD)).length)} unexcused lines of the tip-equal commit (${JSON.stringify(at(scan.texts, HELD, restore).map((t) => t.location + "|" + t.text))}, same parser, same bytes)`,
  );
  // THE READ THE EXCUSE CAME FROM — by its ABSENCE. No path differs, so a per-path answer
  // has nothing to name and could not have silenced anything here; the scan reached this
  // answer on the whole-tree reading, and the count read was never asked. The reads are
  // matched on argv SHAPE, not on the answer they returned: a recorder keyed on stdout would
  // have called the empty name-only read "no read at all" and this row would have been green
  // against a scan that asked neither question.
  assert(
    rec.tip.length === 1 &&
      rec.nameOnly.length === 1 &&
      rec.nameOnly[0]?.includes(restore) === true &&
      rec.numstat.length === 0,
    `and it got there on the whole-tree answer alone: ${String(rec.tip.length)} tip resolve(s), ${String(rec.nameOnly.length)} name-only read(s) of THIS commit answering no path, ${String(rec.numstat.length)} per-path count read(s) (${JSON.stringify([rec.nameOnly, rec.numstat].map((r) => r.map((a) => String(a[4] ?? "").slice(0, 9))))})`,
  );

  // CONTROL, the whole-tree answer's own boundary: the sibling commit that MADE the line the
  // tip-equal commit re-emits. git's own count read says the held path carries an added line
  // against the destination, so it earns no excuse, and its own added line must be reported.
  // A wiring that handed the tip-equal commit's whole-tree answer to its sibling reddens
  // here while the excuse above stays green.
  const reformats = (await listedCommits([restore])).filter((c) => c !== restore);
  assert(reformats.length === 1, `PRECONDITION: the range holds exactly one commit besides the restoring one (${JSON.stringify(reformats.map((x) => x.slice(0, 9)))})`);
  const sibling = reformats[0] as string;
  const siblingAdded = await treeRows("--numstat", tip, sibling);
  assert(
    siblingAdded.length === 1 &&
      /^\d+$/.test(siblingAdded[0]?.split("\t")[0] ?? "") &&
      Number(siblingAdded[0]?.split("\t")[0]) > 0 &&
      siblingAdded[0]?.endsWith(HELD) === true,
    `PRECONDITION: git's own count read gives the held path a NON-ZERO added-line count for the sibling (${JSON.stringify(siblingAdded)}) — it differs from the destination, so it has no excuse to be given`,
  );
  const siblingScan = await scanRange({ commits: [sibling] }, passThrough as unknown as ExecFn);
  const reported = at(siblingScan.texts, HELD, sibling);
  assert(
    reported.length > 0 && reported.some((t) => t.text.includes(REPRINTED)),
    `control: the reformatting commit's own added line IS reported by the production scan (${JSON.stringify(reported.map((t) => t.location + "|" + t.text))}) — the whole-tree answer belongs to the commit that earned it`,
  );
  // The term lives at the added path, not the reformatted one — the reformat's own line is
  // public text — so the matcher is run over the scan whose texts DO carry it.
  await commitOne(ADDED, `token = ${TERM}\n`, "chore: a commit differing from the destination only at the added path");
  const added = (await git("rev-parse", "HEAD")).trim();
  assert(
    (await treeRows("--name-only", tip, added)).join() === ADDED,
    `PRECONDITION: the added-path commit differs from the destination at exactly ${ADDED}`,
  );
  const addedScan = await scanRange({ commits: [added] }, passThrough as unknown as ExecFn);
  const addedTexts = at(addedScan.texts, ADDED, added);
  assert(
    addedTexts.length > 0 && addedTexts.every((t) => t.text.includes(TERM)),
    `control: the added path IS reported by the production scan, term and all (${JSON.stringify(addedTexts.map((t) => t.location + "|" + t.text))})`,
  );
  const addedHits = await judge(addedScan.texts);
  assert(
    addedHits.some((h) => h.location.includes(ADDED) && h.line >= 1) &&
      !addedHits.some((h) => h.location.includes(HELD) && h.location.includes(added.slice(0, 9))),
    `and the production matcher refuses the added path and finds nothing at the held path of that commit (${JSON.stringify(addedHits.map((h) => h.location))})`,
  );
  await reset();
}

// ── C. THE EXCUSE IS DERIVED FROM THE COMMAND, NOT ASSUMED. The identity destination comes
// from the words of the command the scan is handed; a scan whose command names no push
// destination has no tip to compare a tree against, and then every re-emitted line of the
// very same fixture must be reported. The arm above is green because a tip was resolved;
// this row is green because it was not.
{
  await reset();
  await commitOne(HELD, DIRTY, "chore: the destination holds the term");
  const tip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(tip);
  await commitOne(HELD, `${DIRTY}${REPRINTED}\n`, "chore: reformat it, adding a line the destination lacks");
  await commitOne(HELD, DIRTY, "chore: restore it exactly");
  const restore = (await git("rev-parse", "HEAD")).trim();
  const ownChunk = await chunkTexts(restore, undefined);
  assert(
    ownChunk.some((t) => t.location.includes(HELD)),
    `PRECONDITION: the restoring commit's OWN chunk carries added lines at the held path (${JSON.stringify(ownChunk.map((t) => t.location + "|" + t.text))}) — an empty own-patch would leave this row nothing to report`,
  );
  assert(
    (await treeRows("--name-only", tip, restore)).length === 0,
    "PRECONDITION: that same fixture is whole-tree-excusable when a tip IS resolved, so the report below is about the missing destination and not a broken fixture",
  );
  const unexcused = ownChunk.filter((t) => t.location.includes(HELD));
  const rec = identityRecorder();
  // A command with no verb and no destination: `git status`. The reader's own subcommands
  // and flags are asserted alongside, since the chunk read is built from them and a scan
  // that lost them would not resolve a tip either — and then this row would prove nothing.
  const noCommand = await scanRange({ commits: [restore] }, rec.exec, "git status");
  assert(
    RANGE_LIST_SUBCOMMAND === "rev-list" &&
      RANGE_PATCH_SUBCOMMAND === "log" &&
      RANGE_PATCH_FLAGS.join(" ") === ["--patch", "--format="].join(" "),
    `PRECONDITION: the chunk read is built from the range module's own subcommands and flags (${RANGE_LIST_SUBCOMMAND}, ${RANGE_PATCH_SUBCOMMAND}, ${RANGE_PATCH_FLAGS.join(" ")})`,
  );
  assert(
    at(noCommand.texts, HELD, restore).length === unexcused.length,
    `a scan whose command names no push destination has no tip to compare against and reports every re-emitted line (${String(at(noCommand.texts, HELD, restore).length)} of ${String(unexcused.length)}) — the excuse is earned from the command's words, never assumed`,
  );
  assert(
    rec.tip.length === 0,
    `and no tip was resolved for it (${String(rec.tip.length)} tip read(s))`,
  );
  await reset();
}

cleanup();
process.exit(exit);
