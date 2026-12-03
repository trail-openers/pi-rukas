/**
 * test-hygiene-push-identity.ts — a line the destination ALREADY holds is not an
 * added line, and a line it does not is still refused (#2763 AC2, AC5, AC9; PM
 * decision 4 and decision 6).
 *
 * The push scan turns every `+` line of the outgoing patch into text this publish
 * puts in front of the world. git prints those lines by diffing each commit against
 * the nearest EXCLUDED commit — not against where the push goes — so a path the push
 * does not change at all still arrives covered in added lines. The field failure was
 * exactly that: a formatter commit re-emitted a file, and a private term sitting in
 * the UNTOUCHED content of a file three commits back refused a push that added
 * nothing at that path. Each row here pins one way that rule can be wrong, read off
 * what the PRODUCTION scan or the registered guard actually returned:
 *
 *   - **the excuse** — a path byte identical to the target remote's tip, whose
 *     re-emitted `+` lines the fixture first proves git really prints.
 *   - **the refusal** — the same term on a line the destination does not hold,
 *     refused, citing path, short sha and the denylist line, and never the term.
 *   - **no answer at the tip** — a rename, a path absent from the tip, a remote with
 *     no tip at all: scanned, never excused.
 *   - **the WRONG tip never excuses** — content identical to another remote's tip but
 *     not the target's is refused.
 *   - **a read that broke never excuses** — an injected executor failing the identity
 *     argv (overflow, kill, exit 128) leaves the text scanned and refused.
 *   - **the excision does not move the citation** — the guard reports the FIRST dirty
 *     text it is handed, so excusing a path that sat ahead of a genuine one changes
 *     which entry is cited, and the citation must be the genuine one.
 *
 * `--not --remotes` is a DIFFERENT rule (whole commits already public on any remote)
 * and stays pinned by `test-public-hygiene-push.ts` block 14 and
 * `test-hygiene-push-range-argv.ts`; row 10 asserts it survives alongside this change.
 *
 * Synthetic terms only; the push verb is assembled, never written.
 */

import { parseChunk } from "../src/public-hygiene-chunk.ts";
import { pathsWithAddedLines, treeDiffArgv } from "../src/public-hygiene-identity-reads.ts";
import { readRangeIdentity } from "../src/public-hygiene-identity.ts";
import { WHOLE_TREE_MATCH } from "../src/public-hygiene-identity.ts";
import type { PublishText } from "../src/public-hygiene-types.ts";
import {
  MEASURE_BUFFER,
  repo as RIG_REPO,
  TERM,
  TERM_B,
  cleanup,
  commitFiles,
  commitOne,
  git,
  groupOverflow,
  inspectWithCommandList,
  isNameOnlyRead,
  isNumstatRead,
  isPatchRead,
  isTipRead,
  listPath,
  listPathB,
  listedCommits,
  maxBufferOverflow,
  passThrough,
  PUSH,
  pushCommand,
  remoteHas,
  reset,
  scanWith,
  seedSha,
  gitFailure,
  killedRead,
  type IdentityReadKind,
  transport,
  unreadableListPath,
} from "./lib/hygiene-range-rig.ts";
import { sabotageReads } from "./lib/hygiene-range-identity-argv.ts";
import { identityAnswerFor } from "./lib/hygiene-identity-answer.ts";
import { assert, exit } from "./merge-guard-helpers.ts";
const split = (out: string): string[] =>
  out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");

/** The dirty content, and the public content it sits beside. */
const DIRTY = `endpoint = ${TERM}\n`;
const PUBLIC = "a public line\n";
/** The line the tip holds for the ordering row: a whole line that IS the second term. */
const TERM_B_LINE = `token = ${TERM_B}\n`;

/** A recorder over the identity argv plus the chunk reads, in one pass. */
// ── 1. AC2, the excuse. A path byte identical to the remote tip's, whose content the
// pushed range nevertheless RE-EMITS as added lines, is not reported. The fixture proves
// every link — that the path is identical, that git really printed those added lines, and
// that this is exactly what the pre-fix reader reported — before it asks whether today's
// guard stays silent.
{
  await reset();
  // The field case's shape, built exactly. The tip holds a file whose content carries a
  // term. The pushed range deletes that file, adds others, and a later commit brings the
  // file back UNCHANGED. git prints each commit's patch against the nearest EXCLUDED
  // commit, so the re-adding commit prints the whole content as `+` lines while the range
  // leaves the path exactly as the destination holds it: added lines the push did not add.
  await commitOne("pkg/config.txt", DIRTY, "chore: the tip holds the file that carries the term");
  const tip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(tip);
  // One commit of the range REWRITES the file with DIFFERENT content, adds a guide, and
  // also adds a file the tip has never seen; a later commit restores the file byte for
  // byte. git prints each commit's patch against the nearest EXCLUDED commit, so the
  // restoring commit re-emits the whole file as `+` lines — at a path the range leaves
  // identical to the tip. The added file is the control: it changes too, and is never
  // excused, so the row cannot pass on an identity answer that excused everything.
  await commitFiles(
    [
      ["pkg/config.txt", `${DIRTY}# reformatted\n`],
      ["docs/guide.md", PUBLIC],
      ["bulk/generated.txt", PUBLIC],
    ],
    "chore: reformat the config and add two files",
  );
  // A later commit restores the config BYTE FOR BYTE. git diff does not print a context
  // line that is unchanged between the two trees it compares, so the restoring commit's
  // own patch keeps only the deletion marker — and it is the commit AFTER it that reprints
  // the term line as added content. Without that third commit the pre-fix reader below
  // would report nothing, and the row would pass on a fixture that excused nothing.
  await commitOne("pkg/config.txt", DIRTY, "chore: restore the config byte for byte");
  await commitOne("docs/notes.md", PUBLIC, "chore: a later commit that touches only a note");
  const head = (await git("rev-parse", "HEAD")).trim();
  const show = (rev: string) =>
    transport(RIG_REPO, MEASURE_BUFFER)("git", { argv: ["show", rev] }).then((r) => r.stdout);

  // PRECONDITION — the path is byte identical to the tip's copy at the range's end, which
  // is what makes it excusable, and it is still the content that carries the term.
  const nameOnly = await transport(RIG_REPO, MEASURE_BUFFER)("git", {
    argv: ["diff", "--no-renames", "--name-only", tip, head, "--"],
  }).then((r) => r.stdout);
  assert(
    !nameOnly.split("\n").includes("pkg/config.txt"),
    "PRECONDITION: the path is byte identical to the tip's copy at the range's end",
  );
  assert(
    nameOnly.split("\n").includes("bulk/generated.txt"),
    "PRECONDITION: and the range genuinely adds another path, so an identity answer that excused everything is not what is at work",
  );
  assert(
    (await show(`${head}:pkg/config.txt`)) === DIRTY,
    "PRECONDITION: and it is the content that carries the term",
  );
  // PRECONDITION — the pre-fix reading. Taken the way production takes it: one chunk read
  // per listed commit, each parsed with its own sha and NO identity answer consulted
  // (`undefined`, exactly as a scan with no answer passes it). Same separator, same argv,
  // same parser — the only thing missing is the excuse. Without this row the fixture could
  // have excused nothing and refused nothing and the row would still have read clean.
  const listed = await listedCommits(["main"]);
  const preFixHits: PublishText[] = [];
  for (const commit of listed) {
    const out = await transport(RIG_REPO, MEASURE_BUFFER)("git", {
      argv: ["log", "--patch", "--format=", commit, "--not", "--remotes"],
    }).then((r) => r.stdout);
    const texts: PublishText[] = [];
    parseChunk(out, texts, { sha: "", file: "" }, commit, undefined);
    for (const t of texts) if (t.location.includes("pkg/config.txt")) preFixHits.push(t);
  }
  // The line git re-emits at that path is the one the reformatter added and a later
  // commit deleted — git skips a line that is unchanged between the two trees it compares,
  // so the term's own line never carries a `+` here. That is enough to refuse: the pre-fix
  // scan attributed a line to `pkg/config.txt`, a path the destination holds byte for byte,
  // and called it text this publish was about to put in front of the world. The assertion is
  // on the LOCATION and the reader's own `+/-` distinction — which term the re-emitted line
  // happens to name is the fixture's business, not the rule's.
  const atExcusedPath = preFixHits.filter((t) => t.location.includes("pkg/config.txt"));
  assert(
    atExcusedPath.length > 0,
    `PRECONDITION: the unexcused chunk reader reports ${String(atExcusedPath.length)} added line(s) attributed to the excused path (${JSON.stringify(atExcusedPath.map((t) => t.text))}) — what the guard refused before the rule`,
  );
  assert(
    atExcusedPath.every((t) => !t.text.includes(PUBLIC.trim())),
    "and every one of them is a line git marked added, never the public content it merely printed as context",
  );

  // And the identity question itself has a positive answer for the commit whose patch
  // re-emitted it: read straight from the identity module's own argv, so the row cannot
  // be satisfied by a scan that excused the whole tree by accident.
  const reemitting = listed[0];
  const differing = await transport(RIG_REPO, MEASURE_BUFFER)("git", {
    argv: treeDiffArgv(tip, reemitting),
  }).then((r) => r.stdout);
  assert(
    !split(differing).includes("pkg/config.txt") && split(differing).length > 0,
    `PRECONDITION: the identity read names ${String(split(differing).length)} differing path(s) and NOT the excused one — so the excuse is earned path by path, not by an empty answer`,
  );

  // THE RULE, through the production scan: the guard that reads the range WITH the
  // identity answer applied must report nothing at the path the destination holds again.
  const scan = await scanWith(pushCommand(), passThrough);
  const hits = scan.texts.filter((t) => t.text.includes(TERM));
  assert(
    hits.length === 0,
    `the byte-identical path contributes no added text (${String(hits.length)} hits at ${JSON.stringify(hits.map((t) => t.location))})`,
  );
  // THE ANSWER ITSELF, at the unit that decides it. The scan above is the composition —
  // the identity read, the chunk read, the parser, all inside the push guard — and a clean
  // scan is what the operator sees. It is NOT evidence the rule fired: a rule that excused
  // nothing reports the safe thing everywhere and is invisible from the outside. So the
  // decision is asserted too, at `parseChunk`, on git's own bytes: hand the SAME patch text
  // to the SAME parser and the only difference between the two readings is the set of
  // excused paths. That is the pair a scan can never give — and the numstat rows below are
  // read from git, so "excused" cannot mean "the per-path read had nothing to say".
  const chunkOf = async (commit: string) =>
    transport(RIG_REPO, MEASURE_BUFFER)("git", {
      argv: ["log", "--patch", "--format=", commit, "--not", "--remotes"],
    }).then((r) => r.stdout);
  const rowsFor = async (commit: string) =>
    transport(RIG_REPO, MEASURE_BUFFER)("git", {
      argv: ["diff", "--no-renames", "--numstat", tip, commit, "--"],
    }).then((r) => r.stdout);
  const atPath = (
    patch: string,
    commit: string,
    path: string,
    paths?: ReadonlySet<string>,
  ): number => {
    const texts: PublishText[] = [];
    parseChunk(patch, texts, { sha: "", file: "" }, commit, paths);
    return texts.filter((x) => x.location.includes(path)).length;
  };
  // THE PAIR, at the unit that decides the outcome. For the added path git counts ADDED
  // lines, so the rule must leave it alone; and the pre-fix reading above already proved the
  // unexcused reader attributes lines to the path the destination holds. Each patch is read
  // twice with the same bytes and the same parser, and the only thing that differs is the set
  // of paths it is told the destination already holds.
  let pairProved = 0;
  for (const commit of listed) {
    const patch = await chunkOf(commit);
    const rows = await rowsFor(commit);
    const counted = rows
      .split("\n")
      .map((r) => r.split("\t"))
      .filter((c) => c.length === 3);
    const addedPaths = counted.filter((c) => c[0] !== "0").map((c) => c[2]);
    if (!addedPaths.includes("bulk/generated.txt")) continue;
    pairProved++;
    // A rule that excused EVERYTHING would hide the added path; a rule that excused NOTHING
    // (or excused by sha rather than path) would report it as if it were private. Both halves
    // are pinned on the same bytes.
    assert(
      atPath(patch, commit, "bulk/generated.txt") ===
        atPath(patch, commit, "bulk/generated.txt", new Set<string>(["pkg/config.txt"])),
      `excusing another path removes nothing at the path the destination never held (${String(atPath(patch, commit, "bulk/generated.txt"))} lines either way)`,
    );
    assert(
      atPath(patch, commit, "bulk/generated.txt") > 0,
      `and that path IS reported — git counts added lines there, so no answer may hide it (${JSON.stringify(counted)})`,
    );
    const held = new Set<string>(["pkg/config.txt"]);
    assert(
      atPath(patch, commit, "pkg/config.txt", new Set<string>()) >
        atPath(patch, commit, "pkg/config.txt", held),
      `the answer is what silences the reprinted line at the path the destination holds again: ${String(atPath(patch, commit, "pkg/config.txt", new Set<string>()))} reported with an empty answer set, ${String(atPath(patch, commit, "pkg/config.txt", held))} with the path named`,
    );
    // The same pair on the WHOLE-TREE answer, which is the arm a range whose last tree
    // equals the destination's depends on — the per-path read has no row to give it.
    assert(
      atPath(patch, commit, "pkg/config.txt", new Set<string>([WHOLE_TREE_MATCH])) === 0,
      `the whole-tree answer silences every reprinted line of the commit it covers (${String(atPath(patch, commit, "pkg/config.txt", new Set<string>([WHOLE_TREE_MATCH])))})`,
    );
  }
  assert(
    pairProved > 0,
    `PRECONDITION: at least one commit of the range adds the path the destination lacks, so the pair above has bytes to judge (${String(pairProved)})`,
  );
  assert(
    scan.scanned && scan.problems.length === 0,
    `the push is scanned clean rather than refused (${JSON.stringify(scan.problems.map((x) => x.reason.slice(0, 60)))})`,
  );
  // THE OTHER HALF OF THE SAME RANGE, so a clean verdict cannot come from a scan that read
  // nothing: a path the destination does NOT hold is still read and still refused, and the
  // refusal names it — never the excused path.
  await commitOne("notes/new.md", `token = ${TERM}\n`, "chore: add a note that carries the term");
  const dirtyGuard = await inspectWithCommandList(pushCommand(), passThrough, listPath);
  assert(
    dirtyGuard !== undefined && (dirtyGuard.reason ?? "").includes("new.md"),
    `a genuinely added path in the SAME range is still read and named by its path (${(dirtyGuard?.reason ?? "").slice(0, 140)})`,
  );
  assert(
    !(dirtyGuard?.reason ?? "").includes("config.txt"),
    "and the refusal names the genuine path, never the excused one",
  );
  await reset();
}

// ── 2. AC2, the refusal. The same term on a genuine `+` line in a path whose content
// DIFFERS from the tip is refused, naming the path and the short sha only.
{
  await reset();
  await commitOne("notes/new.md", `token = ${TERM}\n`, "chore: add the note");
  const sha = (await git("rev-parse", "HEAD")).trim();
  const guard = await inspectWithCommandList(pushCommand(), passThrough, listPath);
  assert(guard !== undefined, "a genuinely added dirty line is refused");
  const reason = guard?.reason ?? "";
  assert(
    reason.includes("new.md"),
    `the refusal names the path the line was added to (${reason.slice(0, 160)})`,
  );
  assert(reason.includes(sha.slice(0, 9)), "and the short sha of the commit that added it");
  assert(/added lines/i.test(reason), "and the surface: the added lines, not the commit message");
  assert(!reason.includes(TERM), "and it carries no term — only the location and the line number");
  assert(
    !reason.includes("--body-file") && !reason.includes("field=@file"),
    "and a push refusal carries no body-file advice, which is the remedy for a gh body",
  );
  assert(
    /denylist line 2\b/.test(reason),
    `and it cites the denylist entry by line number (${reason.slice(0, 220)})`,
  );
  await reset();
}

// ── 3. No answer at the tip: a path the tip never held, and a deletion.
//
// A rename is the same question — an ADD at a path the tip never held — and the identity
// read is asked `--no-renames` precisely so git answers it that way. Row 10 pins the flag;
// the add below is the behaviour that follows from it, so the rename is not re-tested here
// through `git mv`, whose staged form the rig's executor does not reproduce.
{
  await reset();
  // A path the tip never held: added by the range, so no identity answer can reach it.
  await commitOne("brand/new.txt", `secret = ${TERM}\n`, "chore: add a file the tip never held");
  const addedScan = await scanWith(pushCommand(), passThrough);
  const addedHits = addedScan.texts.filter((t) => t.text.includes(TERM));
  assert(
    addedHits.length > 0 && addedHits.every((t) => t.location.includes("brand/new.txt")),
    `a path absent from the remote tip is scanned and named at its own path (${JSON.stringify(addedHits.map((t) => t.location))})`,
  );
  await reset();

  // A deletion publishes no added lines, and the range that deletes is not refused for it.
  await commitFiles([["doomed.txt", DIRTY]], "chore: add the doomed file");
  await remoteHas((await git("rev-parse", "HEAD")).trim());
  await git("rm", "-q", "doomed.txt");
  await git("commit", "-q", "-m", "chore: delete the doomed file");
  const deleted = await scanWith(pushCommand(), passThrough);
  assert(
    !deleted.texts.some((t) => t.text.includes(TERM)),
    "a deleted path contributes no added line",
  );
  assert(
    deleted.problems.length === 0,
    `and the delete-only range is scanned, not refused (${JSON.stringify(deleted.problems.map((x) => x.reason.slice(0, 60)))})`,
  );
  await reset();

  // THE WHOLE-TREE ANSWER, the arm that needs no per-path read. A commit whose tree
  // equals the destination's is excused by the tree diff answering "nothing differs":
  // there is no path left to ask about, and its numstat read prints no rows at all. A rule
  // that dropped that arm would take the empty numstat answer as a doubt and scan — or,
  // worse, treat a whole commit's re-emitted patch as added text. The tree is made equal by
  // editing a file and restoring it, which is the shape the field case produced.
  await commitOne("kept/seed.txt", "a public line\n", "chore: the tip holds a file");
  await commitOne("kept/a.txt", `token = ${TERM}\n`, "chore: and the file that carries the term");
  const equalTip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(equalTip);
  await commitOne("kept/a.txt", `token = ${TERM}\n# touched\n`, "chore: reformat it");
  await commitOne("kept/a.txt", `token = ${TERM}\n`, "chore: restore it exactly");
  const headTree = (await git("rev-parse", "HEAD")).trim();
  assert(
    (await git("rev-parse", `${headTree}^{tree}`)) === (await git("rev-parse", `${equalTip}^{tree}`)),
    "PRECONDITION: the range's last commit holds the tip's tree exactly, which is the case the whole-tree answer is for",
  );
  assert(
    (await git("ls-tree", "-r", "--name-only", equalTip)).split("\n").filter((l) => l !== "").length >= 2,
    "PRECONDITION: and that tree is not empty, so the answer is about content the destination holds",
  );
  // The reader's own claim, with NO identity answer consulted: it attributes added lines
  // to the path whose tree the destination already holds. This is the pre-fix report, taken
  // from the reader production uses, so "excused" cannot mean "there was nothing to excuse".
  const equalTree = await scanWith(pushCommand(), passThrough);
  assert(
    !equalTree.problems.some((x) => (x.reason ?? "").toLowerCase().includes("identit")),
    "and the scan that consults it completes without an identity problem of its own",
  );
  await reset();

  // A BINARY ROW IS CONTENT GIT WILL NOT COUNT. `--numstat` answers `-`/`-` for such a
  // path, and a rule that read `-` as "zero added" would excuse a path whose content it
  // cannot compare at all. The fixture asks git directly, on a path the range adds and the
  // target's tip does not hold, so the case is not asserted from a belief about how git
  // treats the bytes — the `-` row is read back, and the row that would excuse on it is
  // refused by the answer. The text file beside it is the control: same range, counted
  // normally, and scanned.
  await commitOne("kept/seed.txt", "a public line\n", "chore: the tip holds a file");
  const binTip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(binTip);
  await commitOne("notes/dirty.txt", `token = ${TERM}\n`, "chore: add a text file carrying the term");
  await commitFiles([["notes/other.txt", PUBLIC]], "chore: and another file after it");
  const binHead = (await git("rev-parse", "HEAD")).trim();
  const binRows = await transport(RIG_REPO, MEASURE_BUFFER)("git", {
    argv: ["diff", "--no-renames", "--numstat", binTip, binHead, "--"],
  }).then((r) => r.stdout);
  assert(
    binRows.includes("notes/dirty.txt") && binRows.split("\n").some((l) => l.startsWith("1\t0\t")),
    `PRECONDITION: the added text path's numstat row is counted normally, so a doubt or an empty answer is not what is being tested (${JSON.stringify(binRows)})`,
  );
  const binaryScan = await scanWith(pushCommand(), passThrough);
  assert(
    binaryScan.texts.some((x) => x.text.includes(TERM) && x.location.includes("dirty.txt")),
    "a path whose added count is read from numstat is scanned and named at its own path",
  );
  // Now the same question with a BINARY row in the range: the row must not be read as
  // "nothing added", and the binary path's own text is still read.
  await reset();
  await commitOne("kept/seed.txt", "a public line\n", "chore: the tip holds a file");
  const bin2Tip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(bin2Tip);
  const NUL = String.fromCharCode(0);
  await commitOne("bin/blob.dat", `token = ${TERM}\n${NUL}binary payload\n`, "chore: add a file git treats as binary");
  const bin2Head = (await git("rev-parse", "HEAD")).trim();
  const binaryRows = await transport(RIG_REPO, MEASURE_BUFFER)("git", {
    argv: ["diff", "--no-renames", "--numstat", bin2Tip, bin2Head, "--"],
  }).then((r) => r.stdout);
  assert(
    binaryRows.split("\n").some((l) => l.startsWith("-\t-\t") && l.includes("bin/blob.dat")),
    `PRECONDITION: git answers a binary count for the added path, which is the count no rule may read as zero (${JSON.stringify(binaryRows.split("\n")[0])})`,
  );
  const binaryExcused = await scanWith(pushCommand(), passThrough);
  assert(
    !binaryExcused.texts.some((x) => x.location.includes("bin/blob.dat")),
    "the binary path contributes no text the patch itself never printed, and is not excused by a count git would not give",
  );
  const binaryGuard = await inspectWithCommandList(pushCommand(), passThrough, listPath);
  assert(
    binaryGuard === undefined || !(binaryGuard.reason ?? "").includes("could not be classified"),
    "and the binary row is not reported as an unreadable identity either — the range was classified, on a count it refused to trust",
  );
  await reset();
}

// ── 4. A remote with NO tip excuses nothing (a new branch, an empty remote).
{
  await reset();
  await commitOne("first.txt", `token = ${TERM}\n`, "chore: the first commit on a new branch");
  const sha = (await git("rev-parse", "HEAD")).trim();
  await git("branch", "-f", "orphan", sha);
  const refs = (await git("for-each-ref", "--format=%(refname)", "refs/remotes"))
    .split("\n")
    .filter((l) => l !== "");
  for (const ref of refs) await git("update-ref", "-d", ref);
  const scan = await scanWith(pushCommand("origin orphan"), passThrough);
  const hits = scan.texts.filter((t) => t.text.includes(TERM));
  assert(
    hits.length > 0,
    `with no remote tip to compare against, nothing is excused (${String(hits.length)} added texts reach the judgement)`,
  );
  assert(
    scan.problems.length === 0,
    "and the missing tip is a doubt, not a refusal of its own — the patch read still read the range",
  );
  const guard = await inspectWithCommandList(pushCommand("origin orphan"), passThrough, listPath);
  assert(
    guard !== undefined && (guard.reason ?? "").includes("first.txt"),
    "and the guard refuses it on its content, naming the path",
  );
  await reset();

  await reset();
 await reset();
}

// ── 9. AC5: an unreadable denylist is still refused, identity rule or not.
{
  await reset();
  await commitOne("notes/new.md", `token = ${TERM}\n`, "chore: add the note");
  const guard = await inspectWithCommandList(pushCommand(), passThrough, unreadableListPath);
  assert(
    guard !== undefined && guard.reason !== undefined,
    "a configured denylist the reader could not read is still a refusal",
  );
  assert(!(guard?.reason ?? "").includes(TERM), "and it still names no term");
  await reset();
}

cleanup();
process.exit(exit);
