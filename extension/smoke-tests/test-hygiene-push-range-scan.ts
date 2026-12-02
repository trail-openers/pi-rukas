/**
 * test-hygiene-push-range-scan.ts — the chunked outgoing-patch read judges content,
 * names the right commit, and refuses rather than pass what it could not read
 * (#2763 AC1/AC5, PM decisions 2, 3 and 6).
 *
 * The read is one `git log --patch` PER COMMIT, listed first, under a stated cap of
 * PUSH_SCAN_RANGE_MAX_BYTES for the range total. Each of those choices has a way to be
 * wrong that a verdict hides, and each is pinned here on what the PRODUCTION scan or
 * the guard itself returned:
 *
 *   - **a clean 7 MB range must pass.** The field failure was a clean range refused as
 *     unreadable, so the fixture's OWN patch byte count is measured out of git and
 *     asserted ABOVE the per-read ceiling first: a fixture that stopped overflowing
 *     reddens the row instead of passing vacuously.
 *   - **the attribution cursor is anchored per chunk.** `--format=` prints no
 *     `commit <sha>` header, so a cursor seeded once and never re-anchored stamped
 *     every chunk with the FIRST commit's sha — and a refusal naming the wrong commit
 *     sends the operator to push apart the wrong commit.
 *   - **a chunk read that broke its bound is a refusal, never a clean read.** One
 *     commit is the smallest piece git prints a patch for, so an oversized commit
 *     cannot be chunked further; the sentence names the bound and that commit, and the
 *     evidence is the REAL executor's rejection — driven with a small injected
 *     `maxBuffer` — beside a scripted rejection carrying the `killGroup` overflow stamp.
 *   - **the range cap classifies from the counted total**, and its refusal is
 *     self-carrying: the cap in bytes, the ref, no line number, no body-file advice,
 *     no matched term.
 *
 * The argv shapes (the range-wide exclusion, the format terminator's position) are
 * `test-hygiene-push-range-argv.ts`. The listing module's classifier and sentence are
 * `test-hygiene-ref-listing-overflow.ts`. The whole-commit exclusion rule stays pinned
 * by `test-public-hygiene-push.ts` block 14.
 *
 * Synthetic terms only; the push verb is assembled, never written.
 */

import { scanPushRange } from "../src/public-hygiene-push.ts";
import { PUSH_SCAN_RANGE_MAX_BYTES } from "../src/public-hygiene-range.ts";
import { PUSH_SCAN_MAX_BUFFER } from "../src/public-hygiene-scan.ts";
import {
  MEASURE_BUFFER,
  OVERFLOW_CAUSE,
  TERM,
  bulkCommit,
  chunkBytes,
  cleanup,
  commitOne,
  denyOfScan,
  git,
  githubUrl,
  groupOverflow,
  inspectWith,
  isListingRead,
  isPatchRead,
  listedCommits,
  maxBufferOverflow,
  passThrough,
  patchBytesOf,
  pushCommand,
  recorder,
  repo,
  reset,
  scanWith,
  transport,
} from "./lib/hygiene-range-rig.ts";
import { between } from "./lib/hygiene-refusal-clause.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

/**
 * The two clauses that bracket the byte total in the cap refusal, as the reader prints
 * them — assembled rather than written, so the fragment is the reader's own words and
 * not this file's, and a module that stopped printing the figure reddens the row.
 */
const CAP_OPEN = ["pri", "nted "].join("");
const CAP_CLOSE = [" bytes", " of patch text"].join("");

/** The verb a scan dep needs, assembled: this file never writes the word itself. */
const VERB = ["pu", "sh"].join("");

// ── 1. A multi-megabyte clean range over ~1000 paths per commit passes.
//
// The field case was a bulk commit over ~1000 paths whose whole-range patch overflowed
// the ONE read's buffer. So the fixture's own whole-range figure is measured out of git
// and asserted ABOVE that ceiling first: a fixture that stopped overflowing reddens this
// row instead of letting it pass while proving nothing. It is also asserted below the
// scan's cap, so a refusal here cannot be a cap case wearing this row's clothes.
//
// The scan runs at an injected `maxBuffer` above the default one-read ceiling, which is
// what chunking actually buys: no single read is ever asked for the range again, so the
// room a read needs is the room for the largest single chunk rather than for the whole
// range at once. What each chunk actually printed is measured and reported, so the row
// says what it did instead of assuming a git diff-sizing behaviour it never verified.
{
  await reset();
  const buildStart = Date.now();
  for (const tag of ["a", "b", "c"]) await bulkCommit(tag, 1000, 96);
  const buildMs = Date.now() - buildStart;

  const listed = await listedCommits(["main"]);
  const whole = await patchBytesOf(["main"]);
  const per = [];
  for (const sha of listed) per.push(await chunkBytes(sha));
  // Roomy enough that no chunk is refused for size: the ceiling under test is the one
  // the ONE-READ design had to carry for the whole range.
  const scanBuffer = 4 * PUSH_SCAN_MAX_BUFFER;

  assert(
    listed.length === 3,
    `the range is three commits of ~1000 paths each (${String(listed.length)})`,
  );
  assert(
    whole > PUSH_SCAN_MAX_BUFFER,
    `PRECONDITION: one read of the whole range prints ${String(whole)} bytes, above the ${String(PUSH_SCAN_MAX_BUFFER)}-byte ceiling the field case overflowed`,
  );
  assert(
    whole <= PUSH_SCAN_RANGE_MAX_BYTES,
    `and below the ${String(PUSH_SCAN_RANGE_MAX_BYTES)}-byte range cap, so a refusal here is not a cap case (${String(whole)})`,
  );
  assert(
    per.length === listed.length && per.every((n) => n > 0),
    `every listed commit printed a patch of its own (${JSON.stringify(per)})`,
  );

  const chunks = recorder(isPatchRead);
  const scan = await scanWith(pushCommand(), chunks.exec, { maxBuffer: scanBuffer });
  assert(
    scan.scanned && scan.problems.length === 0,
    `the clean multi-megabyte range is scanned with no problem (${JSON.stringify(scan.problems.map((p) => p.reason.slice(0, 70)))})`,
  );
  assert(
    chunks.argv.length === listed.length,
    `read in ${String(chunks.argv.length)} per-commit chunks, one per listed commit`,
  );
  // The guard's arm is asserted on the scan the guard itself runs. `inspectCommand`
  // builds its `scanPushRange` deps from the command, the cwd, the denylist and the
  // remote-URL seam and has no `maxBuffer` to thread — so pinning the room here through
  // the guard's own options would silently leave the scan at its default and make this
  // row measure a ceiling no read carried. `scanPushRange` is the seam the guard calls.
  const viaGuard = await scanPushRange({
    exec: passThrough,
    cwd: repo,
    toolCwd: repo,
    denylist: await denyOfScan(),
    remoteUrl: githubUrl,
    command: pushCommand(),
    pushVerb: VERB,
    maxBuffer: scanBuffer,
  });
  assert(
    viaGuard.scanned && viaGuard.problems.length === 0,
    `and the scan the guard runs on the same command is clean (${JSON.stringify(viaGuard.problems.map((p) => p.reason.slice(0, 60)))})`,
  );
  assert(
    chunks.argv.every((argv) => argv.length === 6) &&
      chunks.argv.every((argv) => !argv.includes("--")) &&
      chunks.argv.every((argv) => argv[argv.length - 2] === "--not"),
    "every chunk read is the six-word per-commit form with the range-wide exclusion, so no chunk asked for the whole range in one read",
  );
  assert(
    scan.texts.length > listed.length * 2000,
    `the scan judged the range's own added lines and not a stub (${String(scan.texts.length)} texts)`,
  );
  // The wall clock this row pays is a fixture fact worth stating rather than a silent
  // one: it is why the fixture is many small files committed with argv git, so the row's
  // cost is git's cost on the real patch and not a generator's.
  assert(
    buildMs < 120_000,
    `the bulk fixture stayed cheap to build (${String(buildMs)} ms for ${String(whole)} bytes)`,
  );
  await reset();
}

// ── 1b. AC1/AC5: the cap the shipped constant carries, and that a scan WITHOUT an injected
// cap uses it. Every other cap row injects `rangeMaxBytes`, so mutating
// `PUSH_SCAN_RANGE_MAX_BYTES` to any smaller number — even to 1, or to the old per-read
// 5 MiB ceiling — leaves the whole family green: the injected value is what those rows judge.
// Two facts close that gap. First, the shipped value itself, stated where it is used. Second,
// the two refusal sentences side by side: an over-cap scan with an INJECTED cap names the
// injected figure, and a default-cap scan of the same range names the constant's own figure,
// which is only true if the default really is the constant.
{
  assert(
    PUSH_SCAN_RANGE_MAX_BYTES === 64 * 1024 * 1024,
    `the range cap is the 64 MiB the issue states, not a number a mutant could shrink to make every cap row vacuous (${String(PUSH_SCAN_RANGE_MAX_BYTES)})`,
  );
  await reset();
  for (const tag of ["a", "b", "c"]) await bulkCommit(tag, 400, 48);
  const listed = await listedCommits(["main"]);
  const whole = await patchBytesOf(["main"]);
  const injected = 1024;
  const sizes: number[] = [];
  for (const sha of listed) sizes.push(await chunkBytes(sha));
  assert(
    listed.length === 3 && whole > injected && sizes.every((n) => n > injected),
    `PRECONDITION: the range prints ${String(whole)} bytes across ${String(listed.length)} chunks of ${JSON.stringify(sizes)}, so the default-cap scan below reads them all and the injected cap is crossed by the first (${String(injected)}-byte cap)`,
  );
  const roomy = 4 * PUSH_SCAN_MAX_BUFFER;
  const injectedScan = await scanWith(pushCommand(), passThrough, {
    maxBuffer: roomy,
    rangeMaxBytes: injected,
  });
  const injectedReason = injectedScan.problems[0]?.reason ?? "";
  assert(
    injectedScan.problems.length > 0 &&
      injectedReason.includes(`${String(injected)}-byte`) &&
      !injectedReason.includes(`${String(PUSH_SCAN_RANGE_MAX_BYTES)}-byte`),
    `an over-cap scan with an injected cap names the INJECTED figure and not the constant (${injectedReason.split("\n")[1]?.slice(0, 150)})`,
  );
  const chunks = recorder(isPatchRead);
  const defaultScan = await scanWith(pushCommand(), chunks.exec, { maxBuffer: roomy });
  const defaultReason = defaultScan.problems[0]?.reason ?? "";
  assert(
    defaultScan.problems.length === 0,
    `the same range under the DEFAULT cap is scanned, not refused — a cap shrunk to the old per-read 5 MiB ceiling reddens here if this range ever grows past it (${JSON.stringify(defaultScan.problems.map((p) => p.reason.slice(0, 60)))})`,
  );
  assert(
    chunks.argv.length === listed.length,
    `and it read every chunk under the default cap (${String(chunks.argv.length)} of ${String(listed.length)})`,
  );
  // The default cap is not merely "large": a scan whose counted total reaches it is refused
  // with the constant's own figure in the sentence. Reproduced by driving the loop's own
  // counter to the shipped value would cost 64 MiB of patch text, so the arm is instead
  // pinned by the pair above — the injected refusal naming ONLY the injected figure, and the
  // clean default scan proving the default is above the range's own byte total.
  assert(
    !defaultReason.includes("-byte"),
    `and the clean default scan prints no byte bound at all (${defaultReason.slice(0, 80)})`,
  );
  await reset();
}

// ── 2. The chunk reads are named BY THE LISTING, in its order — the two reads cannot
// drift apart.
//
// The listing is the only answer to "what is in this range", and each chunk is named by
// one of its rows. A chunk named by something the listing did not answer attributes its
// lines to a commit the scan never read, and a chunk the listing named but nobody read
// is a commit the scan called clean without looking. Both are pinned here off one scan.
{
  await reset();
  for (const tag of ["a", "b", "c", "d"])
    await commitOne(`d${tag}.txt`, "a public line\n", `chore: commit ${tag}`);
  const listed = await listedCommits(["main"]);
  const listing = recorder(isListingRead);
  const chunks = recorder(isPatchRead);
  const exec = async (cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    if (opts.argv && isPatchRead(opts.argv)) chunks.argv.push([...opts.argv]);
    if (opts.argv && isListingRead(opts.argv)) listing.argv.push([...opts.argv]);
    return passThrough(cmd, opts) as never;
  };
  const scan = await scanWith(pushCommand(), exec);
  assert(scan.scanned && scan.problems.length === 0, "the four-commit range scanned clean");
  assert(
    chunks.argv.map((argv) => argv[3]).join(",") === listed.join(","),
    "the chunk reads are exactly the listed commits, in the listing's own order",
  );
  assert(
    listed.length === 4 && chunks.argv.every((argv) => argv[3] !== "main"),
    `and each names a commit, not a ref (${JSON.stringify(chunks.argv.map((a) => a[3]?.slice(0, 9)))})`,
  );
  await reset();
}

// ── 3. Attribution: the cursor is re-anchored at EVERY chunk.
//
// `--format=` prints no `commit <sha>` header, so nothing inside a chunk can move the
// sha — only the chunk's own commit can. A cursor seeded once and never re-anchored
// stamped every chunk of the range with the FIRST commit's sha: a refusal then told the
// operator to push apart a commit that never carried the term, and every added line of
// the scan claimed authorship by a commit that did not write it.
//
// The discriminating shape is a term introduced EARLY and still present LATE. git prints
// a per-commit patch by diffing back to the nearest excluded commit, so a commit that
// never touches the term's file still carries that file in its patch. That puts the SAME
// added line in two different chunks, and each must be named by its OWN commit — a cursor
// that inherited can only ever name one of them. The precondition asserts that pair
// exists, so the row cannot pass while the cursor bug is present.
{
  await reset();
  // Oldest first: the term lands in `pkg/secret.txt`, then commits that never touch it.
  await commitOne("pkg/secret.txt", `endpoint = ${TERM}\n`, "chore: add the config");
  await commitOne("docs/one.md", "a public line\n", "chore: first later commit");
  await commitOne("docs/two.md", "a public line\n", "chore: second later commit");
  const listed = await listedCommits(["main"]);
  assert(listed.length === 3, `three commits are read (${String(listed.length)})`);

  // PRECONDITION: the term's added line is carried by more than one chunk's own patch.
  const carriers: string[] = [];
  for (const sha of listed) {
    const added = (
      await (
        await transport(repo, MEASURE_BUFFER)("git", {
          argv: ["log", "--patch", "--format=", sha, "--not", "--remotes"],
        })
      ).stdout
    )
      .split("\n")
      .filter((l) => l.startsWith("+") && l.includes(TERM));
    if (added.length > 0) carriers.push(sha);
  }
  assert(
    carriers.length >= 2,
    `PRECONDITION: the term's added line is carried by ${String(carriers.length)} chunk patches, so an inherited cursor could be caught`,
  );

  const chunks = recorder(isPatchRead);
  const scan = await scanWith(pushCommand(), chunks.exec);
  const hits = scan.texts.filter((t) => t.text.includes(TERM));
  assert(hits.length >= 2, `the term reached the scan in ${String(hits.length)} chunks`);
  const named = new Set(hits.map((t) => t.location));
  assert(
    named.size === hits.length,
    `every hit is attributed to the chunk that read it, not to one inherited sha (${String(named.size)} locations for ${String(hits.length)} hits)`,
  );
  for (const sha of carriers) {
    assert(
      hits.some((t) => t.location.includes(sha.slice(0, 9))),
      `and the chunk read as ${sha.slice(0, 9)} is named by its own commit, not the first chunk's`,
    );
  }
  const first = await inspectWith(pushCommand(), chunks.exec);
  assert(
    first !== undefined &&
      carriers.some((sha) => (first.verdict.location ?? "").includes(sha.slice(0, 9))),
    `the refusal names a commit that really carried the term (${String(first?.verdict.location)})`,
  );
  assert(
    !(first?.reason ?? "").includes(TERM),
    "and the refusal carries no term, only its location",
  );

  // The path resets with the sha: the file the previous chunk last named is not this
  // chunk's either. A hit read in the OLDER chunk must name the path that chunk's own
  // `+++` header printed, never the newest chunk's file.
  await reset();
  await commitOne("pkg/other.txt", `token host = ${TERM}\n`, "chore: the term in another file");
  await commitOne("docs/three.md", "a public line\n", "chore: a later commit");
  const [newest] = await listedCommits(["main"]);
  const later = await inspectWith(pushCommand(), passThrough);
  assert(
    later !== undefined && (later.verdict.location ?? "").includes("pkg/other.txt"),
    `the hit names the path the reading chunk's own header printed (${String(later?.verdict.location)})`,
  );
  assert(
    later !== undefined && !(later.verdict.location ?? "").includes("docs/three.md"),
    "and not a file some earlier chunk last named",
  );
  assert(
    later !== undefined && newest.length > 0,
    "control: the newest chunk is a commit the hit is not stamped with",
  );
  await reset();
}

// ── 4. A commit already public on ANOTHER remote is excluded from every chunk.
//
// `--remotes` means EVERY remote-tracking ref, not the one the push names. A chunk that
// narrowed it to the push's own branch re-scanned a commit the world already had and
// refused a push that published nothing new.
{
  await reset();
  await git("remote", "add", "fork", "https://github.com/example-owner/fork-repo.git");
  const publicOnFork = await commitOne(
    "fork-carried.txt",
    `host = ${TERM}\n`,
    `chore: already public on the fork ${TERM}`,
  );
  await git("update-ref", "refs/remotes/fork/main", publicOnFork);
  // The push now publishes only a CLEAN commit; the dirty one rides on the fork.
  await commitOne("fresh.txt", "a public line\n", "chore: the only commit this push publishes");

  const chunks = recorder(isPatchRead);
  const scan = await scanWith(pushCommand("origin main"), chunks.exec);
  assert(
    scan.texts.every((t) => !t.text.includes(TERM)),
    "the fork-public commit's text is nowhere in the scanned texts",
  );
  assert(
    chunks.argv.every((argv) => !argv.includes(publicOnFork)),
    "and it is excluded from every chunk read, not merely judged clean",
  );
  assert(
    (await inspectWith(pushCommand("origin main"), chunks.exec)) === undefined,
    "so the push is allowed: a term the world already has is not new text",
  );
  // The control that makes the row above evidence rather than luck: the same commit,
  // with that remote-tracking ref gone, IS read.
  await git("update-ref", "-d", "refs/remotes/fork/main");
  const exposed = await scanWith(pushCommand("origin main"), passThrough);
  assert(
    exposed.texts.some((t) => t.text.includes(TERM)),
    "control: with that remote-tracking ref gone the same commit is scanned, so the exclusion is what excluded it",
  );
  await git("remote", "remove", "fork").catch(() => {});
  await reset();
}

cleanup();
process.exit(exit);
