/**
 * test-hygiene-push-range-argv.ts — every chunk the outgoing-patch read makes is a
 * per-commit read that excludes the whole range (#2763 AC1, PM decision 3).
 *
 * The patch used to be one `git log --patch` of the whole range, and a clean range of
 * a few megabytes overflowed that one read's buffer and was refused as unreadable. The
 * read is now one call per commit, listed first with `git rev-list`. Chunking is where
 * two silent-pass hazards live, and neither is visible to a verdict:
 *
 *   - **a chunk that lost the exclusion.** `--not --remotes` is what keeps a commit
 *     already public on ANY remote out of the scan. A chunk that dropped it re-scans
 *     public commits and refuses a push that publishes nothing new — so the modifier
 *     must appear on EVERY chunk and on the listing, range-wide.
 *   - **a chunk that read nothing.** `--format=` is value-hungry: a flag after it is
 *     swallowed as the format value and git prints NOTHING. An empty patch parses to
 *     no added line, so a publish nobody looked at reports as clean. That is why the
 *     terminator's follower is the commit and not a flag.
 *
 * Every row therefore drives `scanPushRange` through a recording executor over a real
 * clone (`lib/hygiene-range-rig.ts`), so the assertion is about the command the
 * scanner actually issued. The scan makes TWO `log` reads over the same sources — the
 * message read (`--format=%H…`) and the patch read — so the recorder selects the patch
 * read by its own shape, and no row can be satisfied by the other read's argv.
 *
 * The bulk 7 MB row, the attribution rows, the cap and the overflow rows are in
 * `test-hygiene-push-range-scan.ts`; the whole-commit exclusion rule stays pinned by
 * `test-public-hygiene-push.ts` block 14.
 *
 * Synthetic terms only; the push verb is assembled, never written.
 */

import {
  FORMAT_TERMINATOR,
  PATCH_FLAG,
  cleanup,
  commitOne,
  isListingRead,
  isPatchRead,
  git,
  listedCommits,
  passThrough,
  pushCommand,
  recorder,
  remoteHas,
  reset,
  scanWith,
} from "./lib/hygiene-range-rig.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const NOT = "--not";
const REMOTES = "--remotes";

/** The exclusion pair, in git's order, at the end of a read's argv. */
const carriesExclusion = (argv: readonly string[]): boolean => {
  const at = argv.indexOf(NOT);
  return at >= 0 && argv[at + 1] === REMOTES;
};

// ── 1. Every chunk read: one commit, the range-wide exclusion, and the format
// terminator followed by the commit rather than by a flag.
{
  await reset();
  const a = await commitOne("r1a.txt", "first public line\n", "chore: first commit");
  const b = await commitOne("r1b.txt", "second public line\n", "chore: second commit");
  const c = await commitOne("r1c.txt", "third public line\n", "chore: third commit");
  const listed = await listedCommits(["main"]);
  const chunked = recorder(isPatchRead);
  const scan = await scanWith(pushCommand(), chunked.exec);

  assert(scan.scanned && scan.problems.length === 0, "the clean range scanned with no problem");
  assert(
    chunked.argv.length === listed.length,
    `one chunk read per listed commit (${String(chunked.argv.length)} reads, ${String(listed.length)} listed)`,
  );
  assert(
    chunked.argv.every((argv) => argv[0] === "log"),
    "and every chunk read is the log subcommand the caller names",
  );
  assert(
    chunked.argv.every((argv) => argv[1] === PATCH_FLAG && argv[2] === FORMAT_TERMINATOR),
    "every chunk carries the diff flag and the format terminator in the reader's own order",
  );
  // THE TERM POSITION. `--format=` swallows the word after it as its value, so a
  // reorder that moved the exclusion next to the terminator printed an empty patch and
  // the scan reported a publish it had never looked at as clean.
  assert(
    chunked.argv.every((argv) => listed.includes(argv[3] ?? "") && !argv[3]?.startsWith("-")),
    "and the word after the terminator is the chunk's own commit, never a flag",
  );
  assert(
    chunked.argv.every(carriesExclusion),
    "and every chunk carries the range-wide --not --remotes exclusion",
  );
  assert(
    chunked.argv.every((argv) => argv.indexOf(NOT) === argv.length - 2),
    "with the exclusion pair last, on the revision side of the argv",
  );
  assert(
    chunked.argv.every((argv) => !argv.includes("--")),
    "and no bare `--` separator, which would put the exclusion on the path side and subtract nothing",
  );
  // The chunks are the LISTING, in its order: a chunk named by something the listing
  // did not answer attributes its lines to a commit the scan never read.
  assert(
    chunked.argv.map((argv) => argv[3]).join(",") === listed.join(","),
    "and the chunk reads are exactly the listed commits, in the listing's order",
  );
  assert(
    chunked.argv[0]?.[3] === c &&
      chunked.argv[1]?.[3] === b &&
      chunked.argv[2]?.[3] === a,
    "the newest commit is read first, which is `git rev-list`'s own order",
  );
  await reset();
}

// ── 2. The listing read itself: the resolved sources and the same exclusion, in
// bounded pages rather than one unbounded read.
{
  await reset();
  await commitOne("r2.txt", "a public line\n", "chore: a commit for the listing row");
  const source = await git("rev-parse", "main");
  const listed = recorder(isListingRead);
  const scan = await scanWith(pushCommand("origin main"), listed.exec);
  assert(scan.scanned, "the scan read the range");
  assert(
    listed.argv.length >= 1,
    `the range was listed with git before any chunk was read (${String(listed.argv.length)} listing rows)`,
  );
  const listing = listed.argv[0] ?? [];
  assert(listing[0] === "rev-list", "the listing is the rev-list subcommand the caller names");
  assert(
    listing.includes(source.trim()) && carriesExclusion(listing),
    `it names the source the refspec reader resolved and the same exclusion (${JSON.stringify(listing)})`,
  );
  assert(
    !listing.includes(PATCH_FLAG),
    "and the listing asks for no patch — the bytes are the chunk reads' job",
  );
  assert(
    listing.some((w) => w.startsWith("--max-count=")) &&
      listing.some((w) => w.startsWith("--skip=")),
    "and the listing asks for a page, not for the whole range in one unbounded read",
  );
  await reset();
}

// ── 3. The bounds the caller handed the scan reach every chunk read.
//
// `maxBuffer` and `timeout` are the two seams a row must drive rather than measure:
// a chunk read that silently fell back to the module's own default would refuse (or
// permit) on a bound no caller asked for, and the refusal's byte figure would then
// quote a ceiling the read never carried.
{
  await reset();
  await commitOne("r3.txt", "a public line\n", "chore: a commit for the bound row");
  await commitOne("r3b.txt", "another public line\n", "chore: a second commit for the bound row");
  const seen: Array<{ argv: string[]; maxBuffer?: number; timeout?: number }> = [];
  const exec = ((cmd: string, opts: { argv?: string[]; cwd?: string; maxBuffer?: number; timeout?: number }) => {
    if (isPatchRead(opts.argv ?? [])) {
      seen.push({ argv: [...(opts.argv ?? [])], maxBuffer: opts.maxBuffer, timeout: opts.timeout });
    }
    return passThrough(cmd, opts) as never;
  }) as never;
  const scan = await scanWith(pushCommand(), exec, { maxBuffer: 4096 });
  assert(scan.scanned && scan.problems.length === 0, "the small range scanned under the tight ceiling");
  assert(
    seen.length === 2,
    `two chunks were read, one per listed commit (${String(seen.length)})`,
  );
  assert(
    seen.length > 0 && seen.every((s) => s.maxBuffer === 4096),
    `every chunk read carried the caller's ceiling, not the module default (${String(seen[0]?.maxBuffer)})`,
  );
  assert(
    seen.length > 0 && seen.every((s) => s.timeout !== undefined && s.timeout > 0),
    "and every chunk read carried the scan's wall clock, so no chunk runs unbounded",
  );
  assert(
    seen.length > 0 && seen.every((s) => s.argv[2] === FORMAT_TERMINATOR),
    "and the tight ceiling did not change the read's shape",
  );
  await reset();
}

// ── 4. An EMPTY listing: two opposite verdicts off one stdout.
//
// `srcs` MINUS every remote-tracking ref legitimately answers with no rows — that is a
// push that publishes nothing new, and refusing it would refuse a re-push of a commit
// the world already has. The SAME empty stdout is also what a git that died quietly
// leaves behind, and a scan that called THAT clean checked nothing and reported
// success. What separates them is the reader's credibility evidence, not the absence of
// rows, and these two rows are the pair that keeps one arm from swallowing the other.
{
  await reset();
  // (a) The subtraction accounts for every commit the source named.
  const publicCommit = await commitOne(
    "r4a.txt",
    "already public content\n",
    "chore: a commit already on the remote",
  );
  await remoteHas(publicCommit);
  const noopChunks = recorder(isPatchRead);
  const noop = await scanWith(pushCommand(), noopChunks.exec);
  assert(
    noop.scanned && noop.problems.length === 0,
    "a range that subtracts to nothing is scanned clean, not refused as an unreadable listing",
  );
  assert(
    noopChunks.argv.length === 0,
    `and the empty listing is honest: no chunk was read at all (${String(noopChunks.argv.length)})`,
  );
  // (b) A listing that printed nothing and gave no evidence it ran is a listing this
  // scan never had, and it arrives as the reader's own whole refusal.
  const silent = await scanWith(pushCommand(), silentListing());
  assert(
    silent.problems.length > 0,
    "a listing that printed nothing is not a clean range — the reader cannot prove it ran",
  );
  assert(
    silent.problems[0]?.selfRefusal === true,
    "and it arrives as the reader's own whole refusal",
  );
  assert(
    (silent.problems[0]?.reason ?? "").includes("answered no commit"),
    `naming the listing it could not read (${String(silent.problems[0]?.reason).slice(60, 200)})`,
  );
  await reset();
}

/**
 * An executor that answers the first listing page with an EMPTY stdout and a
 * complaint on the other stream — the shape of a git that died quietly, a shim that
 * reported its trouble on stderr, or a page flag the installed git would not accept.
 *
 * An empty stdout alone is NOT that shape: the production page reader treats a stdout
 * string as an answer git gave, which is exactly why the credible/incredible split is
 * carried out of the executor rather than guessed from the out stream. So the row must
 * hand the reader the evidence it reads (stderr, a kill, or a non-zero exit), and this
 * is the shape that carries it without inventing a return the executor never produces.
 */
function silentListing() {
  let answered = false;
  return ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    if (isListingRead(opts.argv ?? []) && !answered) {
      answered = true;
      return Promise.resolve({ stdout: "", stderr: "fatal: bad revision" });
    }
    return passThrough(cmd, opts) as never;
  }) as never;
}

// ── 5. A listing page whose read broke its bound is refused naming the listing and
// the bound, never read as an empty range.
{
  await reset();
  await commitOne("r5.txt", "a public line\n", "chore: a commit for the listing overflow row");
  const overflow = Object.assign(new Error("stdout maxBuffer length exceeded"), {
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    maxBuffer: 2048,
  });
  let asked = 0;
  const exec = ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    if (isListingRead(opts.argv ?? [])) {
      asked++;
      return Promise.reject(overflow);
    }
    return passThrough(cmd, opts) as never;
  }) as never;
  const scan = await scanWith(pushCommand(), exec);
  assert(
    scan.problems.length > 0,
    "an overflowing listing is never a clean scan — fail closed",
  );
  const reason = scan.problems[0]?.reason ?? "";
  assert(
    scan.problems[0]?.selfRefusal === true,
    "the refusal owns its whole sentence, so the renderer adds no subject and no body-file advice",
  );
  assert(
    asked > 0 && reason.includes("rev-list") && reason.includes("2048-byte"),
    `and it names which listing broke and the bound that broke (${reason.slice(60, 220)})`,
  );
  assert(
    !reason.includes(["-", "-", "body", "-", "file"].join("")) &&
      !reason.includes(["field", "=", "@", "file"].join("")),
    "and a listing refusal carries no body-file advice for a git read",
  );
  assert(!/denylist line/i.test(reason), "and a listing failure cites no denylist line number");
  await reset();
}

cleanup();
process.exit(exit);
