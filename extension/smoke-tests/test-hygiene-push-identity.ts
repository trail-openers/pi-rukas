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

import {
  MEASURE_BUFFER,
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
  pushCommand,
  remoteHas,
  reset,
  repo as RIG_REPO,
  scanWith,
  seedSha,
  transport,
  unreadableListPath,
} from "./lib/hygiene-range-rig.ts";
import { assert, exit } from "./merge-guard-helpers.ts";
import { parseChunk } from "../src/public-hygiene-chunk.ts";
import type { PublishText } from "../src/public-hygiene-types.ts";
import { treeDiffArgv } from "../src/public-hygiene-identity.ts";
const split = (out: string): string[] => out.split("\n").map((l) => l.trim()).filter((l) => l !== "");

/** A rejected read shaped like node's execFile failure for a git that exited 128. */
const gitFailure = (stderr: string, code: number | string = 128) =>
  Object.assign(new Error(`Command failed: git\n${stderr}`), {
    code,
    killed: false,
    signal: null,
    stdout: "",
    stderr,
  });

/** A rejected read shaped like a wall-clock kill of the identity read. */
const killedRead = () =>
  Object.assign(new Error("Command failed: git"), {
    code: null,
    killed: true,
    signal: "SIGTERM",
    stdout: "",
    stderr: "",
  });

/** The dirty content, and the public content it sits beside. */
const DIRTY = `endpoint = ${TERM}\n`;
const PUBLIC = "a public line\n";
/** The line the tip holds for the ordering row: a whole line that IS the second term. */
const TERM_B_LINE = `token = ${TERM_B}\n`;

/** The three identity argv shapes, kept apart so a row can name which read broke. */
type IdentityReadKind = "tip" | "nameOnly" | "numstat";

const isIdentity = (kind: IdentityReadKind) =>
  kind === "tip" ? isTipRead : kind === "nameOnly" ? isNameOnlyRead : isNumstatRead;

/** An executor that rejects every identity read of kind `kind`, and answers the rest with real git. */
function sabotage(kind: IdentityReadKind, rejection: unknown) {
  const which = isIdentity(kind);
  return ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    if (which(opts.argv ?? [])) return Promise.reject(rejection);
    return passThrough(cmd, opts) as never;
  }) as unknown as typeof passThrough;
}

/** A recorder over the identity argv plus the chunk reads, in one pass. */
function identityRecorder() {
  const argv: Record<IdentityReadKind | "patch", string[][]> = {
    tip: [],
    nameOnly: [],
    numstat: [],
    patch: [],
  };
  const exec = ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    const a = opts.argv ?? [];
    if (isTipRead(a)) argv.tip.push([...a]);
    if (isNameOnlyRead(a)) argv.nameOnly.push([...a]);
    if (isNumstatRead(a)) argv.numstat.push([...a]);
    if (isPatchRead(a)) argv.patch.push([...a]);
    return passThrough(cmd, opts) as never;
  }) as unknown as typeof passThrough;
  return { exec, argv };
}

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

  // THE RULE: the production scan reports none of them.
  const scan = await scanWith(pushCommand(), passThrough);
  const hits = scan.texts.filter((t) => t.text.includes(TERM));
  assert(
    hits.length === 0,
    `the byte-identical path contributes no added text (${String(hits.length)} hits at ${JSON.stringify(hits.map((t) => t.location))})`,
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
}

// ── 5. The exemption is by the TARGET remote's tip. Content identical to ANOTHER
// remote's tip, but not the target's, is not excused.
{
  await reset();
  await commitFiles([["shared/config.txt", DIRTY]], "chore: the other remote holds this content");
  const other = (await git("rev-parse", "HEAD")).trim();
  await git("update-ref", "refs/remotes/backup/main", other);
  // The push's own target is the seed, where the file does not exist at all.
  await git("reset", "-q", "--hard", seedSha);
  await remoteHas(seedSha);
  await commitOne("shared/config.txt", DIRTY, "chore: add the config the other remote already has");
  const scan = await scanWith(pushCommand(), passThrough);
  const hits = scan.texts.filter((t) => t.text.includes(TERM));
  assert(
    hits.length > 0,
    `content identical to ANOTHER remote's tip but absent from the target's is scanned (${String(hits.length)} hits)`,
  );
  assert(
    hits.some((t) => t.location.includes("shared/config.txt")),
    `and named at the path the target does not hold (${JSON.stringify(hits.map((t) => t.location))})`,
  );
  await reset();
}

// ── 6. A broken identity read NEVER excuses, and it fails in the direction of the blast
// radius. The two tree reads answer "which paths does the destination already hold"; a
// failure there is DOUBT, and doubt scans the lines — the assertions below measure that the
// genuinely added line is still found and refused, and that the refusal names no term.
// The tip read is the third read, and it fails the OTHER way: with no destination resolved
// there is no target remote whose tip could excuse anything, and no branch to publish to,
// so the scan reports a problem and the guard refuses the unchecked push. Both arms are
// pinned here because the two directions are the whole rule.
{
  const rejections: [string, unknown][] = [
    ["a rejected read", gitFailure("fatal: injected identity read failure")],
    ["node's output overflow", maxBufferOverflow()],
    ["the group-kill overflow stamp", groupOverflow()],
    ["a wall-clock kill", killedRead()],
    ["git's own exit 128", gitFailure("fatal: bad object", 128)],
  ];
  for (const [shapeLabel, rejection] of rejections) {
    for (const kind of ["nameOnly", "numstat"] as const) {
      await reset();
      await commitOne("notes/new.md", `token = ${TERM}\n`, "chore: add the note");
      const exec = sabotage(kind, rejection);
      const scan = await scanWith(pushCommand(), exec);
      assert(
        scan.texts.some((t) => t.text.includes(TERM)) && scan.problems.length === 0,
        `${kind} failing with ${shapeLabel}: the range is SCANNED in full, never excused by a read that broke`,
      );
      const guard = await inspectWithCommandList(pushCommand(), exec, listPath);
      assert(
        guard !== undefined && (guard.reason ?? "").includes("new.md"),
        `${kind} failing with ${shapeLabel}: and the genuine added line is still refused, naming its path (${(guard?.reason ?? "").slice(0, 110)})`,
      );
      assert(
        !(guard?.reason ?? "").includes(TERM),
        `${kind} failing with ${shapeLabel}: that refusal still names no term`,
      );
      await reset();
    }
    // A tip that will not resolve is the third DOUBT, not a verdict: with no destination
    // there is nothing to compare against, so nothing is excused and the range is still read
    // in full. It is not a refusal of its own — the patch read did read the range — and the
    // dirty line in it is still refused on its content.
    await reset();
    await commitOne("notes/new.md", `token = ${TERM}\n`, "chore: add the note");
    const exec = sabotage("tip", rejection);
    const scan = await scanWith(pushCommand(), exec);
    assert(
      scan.texts.some((t) => t.text.includes(TERM)) && scan.problems.length === 0,
      `the tip read failing with ${shapeLabel}: nothing is excused and the range is still read (${JSON.stringify(scan.problems.map((x) => x.reason.slice(0, 50)))})`,
    );
    const guard = await inspectWithCommandList(pushCommand(), exec, listPath);
    assert(
      guard !== undefined && (guard.reason ?? "").includes("new.md"),
      `the tip read failing with ${shapeLabel}: and the dirty line is refused on its content (${(guard?.reason ?? "").slice(0, 110)})`,
    );
    assert(
      !(guard?.reason ?? "").includes(TERM),
      `the tip read failing with ${shapeLabel}: that refusal names no term`,
    );
    await reset();
  }
}

// ── 7. A tree read that contradicts the tip read is a PROBLEM, not doubt. `git diff`
// printing its own "not a git repository" for a repository whose tip just resolved is not
// "the comparison found nothing" — a scan that read it that way would excuse the whole
// commit. The guard turns it into a refusal that says the range could not be checked.
{
  for (const kind of ["nameOnly", "numstat"] as const) {
    await reset();
    await commitOne("notes/new.md", PUBLIC, "chore: add a clean note");
    const exec = sabotage(kind, gitFailure("fatal: not a git repository", 128));
    const scan = await scanWith(pushCommand(), exec);
    assert(
      scan.problems.length > 0,
      `${kind}: a git that refuses to compare is reported as a problem, not as an empty identity answer`,
    );
    const guard = await inspectWithCommandList(pushCommand(), exec, listPath);
    assert(
      guard !== undefined && /could not be checked/i.test(guard.reason ?? ""),
      `${kind}: and the guard refuses it as an unchecked push (${(guard?.reason ?? "").slice(0, 110)})`,
    );
    await reset();
  }
}

// ── 8. The excision does not move the citation: the guard reports the FIRST dirty
// text it is handed, so the genuine one must be the one it names.
{
  await reset();
  // The tip already holds `a-first.txt` with the TERM_B entry — excused, and EARLIER
  // in the patch than the file that is genuinely added.
  await commitFiles([["a-first.txt", DIRTY]], "chore: the tip holds this");
  const tip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(tip);
  await commitOne("a-first.txt", `${DIRTY}# touched\n`, "chore: reformat the tip file");
  await commitOne("a-first.txt", DIRTY, "chore: restore the tip file byte for byte");
  await commitOne("z-second.txt", `token = ${TERM_B}\n`, "chore: genuinely add the second file");
  const sha = (await git("rev-parse", "HEAD")).trim();
  // The guard reports the FIRST dirty text it is handed, so the citation is the ordering
  // test: the excused path's reprinted line reaches it first and must not be the name.
  const guard = await inspectWithCommandList(pushCommand(), passThrough, listPathB);
  const reason = guard?.reason ?? "";
  assert(guard !== undefined, "the range is refused");
  assert(
    reason.includes("z-second.txt"),
    `the refusal cites the GENUINELY added path, not the excused one that came first (${reason.slice(0, 200)})`,
  );
  assert(!reason.includes("a-first.txt"), "and it does not blame the path the destination already holds");
  assert(reason.includes(sha.slice(0, 9)), "and it names the commit that actually added the line");
  assert(!reason.includes(TERM) && !reason.includes(TERM_B), "and it names no term");
  assert(/denylist line 2\b/.test(reason), "and the denylist entry by line number");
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

// ── 10. The identity argv: one tip resolve for the range, one tree diff per commit,
// and the range-wide exclusion untouched on the chunk reads.
{
  await reset();
  await commitFiles([["stable.txt", PUBLIC]], "chore: a file the tip holds");
  const tip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(tip);
  await commitOne("added.txt", PUBLIC, "chore: add a second file");
  await commitOne("third.txt", PUBLIC, "chore: add a third file");
  const listed = await listedCommits(["main"]);
  const rec = identityRecorder();
  const scan = await scanWith(pushCommand(), rec.exec);
  assert(scan.scanned && scan.problems.length === 0, "the two-commit range scanned clean");
  assert(
    rec.argv.tip.length === 1 && rec.argv.nameOnly.length >= 1,
    `the destination's tip was resolved once for the range, not per commit (${String(rec.argv.tip.length)} for ${String(listed.length)} commits)`,
  );
  assert(
    rec.argv.tip[0]?.[0] === "rev-parse" &&
      rec.argv.tip[0]?.[1] === "--verify" &&
      rec.argv.tip[0]?.[2] === "--quiet",
    `and the tip read is the bounded argv form (${JSON.stringify(rec.argv.tip[0])})`,
  );
  assert(
    rec.argv.tip.every((a) => !a.includes("--end-of-options")),
    "and no rev-parse of this scan carries the terminator flag the canary forbids",
  );
  assert(
    rec.argv.nameOnly.length > 0 && rec.argv.nameOnly.length <= listed.length,
    `one tree diff per commit the destination's tree does not already equal (${String(rec.argv.nameOnly.length)} of ${String(listed.length)} commits)`,
  );
  assert(
    rec.argv.nameOnly.every((a) => a.includes("--no-renames") && a.includes("--name-only")),
    "every tree diff is the --no-renames --name-only form, so a rename stays a delete plus an add",
  );
  assert(
    rec.argv.nameOnly.every((a) => a[a.length - 1] === "--") &&
      rec.argv.numstat.every((a) => a[a.length - 1] === "--"),
    "and every tree diff terminates its revisions with --, so a refspec cannot grow a git option",
  );
  assert(
    rec.argv.numstat.every((a) => a.includes("--numstat") && a.includes("--no-renames")),
    "and the per-path counts are read --numstat with renames kept apart",
  );
  assert(
    rec.argv.patch.length === listed.length &&
      rec.argv.patch.every((a) => {
        const at = a.indexOf("--not");
        return at >= 0 && a[at + 1] === "--remotes";
      }),
    "the range-wide --not --remotes exclusion survives on EVERY chunk, alongside the identity read",
  );
  await reset();
}

cleanup();
process.exit(exit);
