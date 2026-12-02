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

import { PUSH_SCAN_MAX_BUFFER } from "../src/public-hygiene-scan.ts";
import { PUSH_SCAN_RANGE_MAX_BYTES } from "../src/public-hygiene-range.ts";
import { scanPushRange } from "../src/public-hygiene-push.ts";
import {
  OVERFLOW_CAUSE,
  TERM,
  bulkCommit,
  cleanup,
  commitOne,
  denyOfScan,
  git,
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
  githubUrl,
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

/** Room to read a whole range's patch for measurement: above the scan's own cap. */
const MEASURE_BUFFER = 256 * 1024 * 1024;

/** The patch bytes git prints for ONE commit's own diff. */
async function chunkBytes(commit: string): Promise<number> {
  const out = await transport(repo, MEASURE_BUFFER)("git", {
    argv: ["log", "--patch", "--format=", commit, "--not", "--remotes"],
  }).then((r) => r.stdout);
  return out.length;
}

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
    pushVerb: "pu" + "sh",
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

// ── 3. Chunking cuts on COMMIT boundaries, so a denylisted line can never be split so
// that both halves pass.
{
  await reset();
  const long = `${"a".repeat(400)}-${TERM}-${"b".repeat(400)}`;
  await commitOne("split/long.txt", `${long}\n`, "chore: a long added line");
  const chunks = recorder(isPatchRead);
  const scan = await scanWith(pushCommand(), chunks.exec);
  const dirty = scan.texts.filter((t) => t.text.includes(TERM));
  assert(dirty.length === 1, `the whole line reached the scan as one text (${String(dirty.length)})`);
  assert(
    dirty[0]?.text.trim() === long,
    "byte for byte: no chunk boundary divided it, because the boundary is a commit",
  );
  assert(
    (await inspectWith(pushCommand(), chunks.exec)) !== undefined,
    "and the push is refused on it",
  );
  // PRECONDITION for the row above: a `--format=` patch prints no `commit <sha>`
  // header, so nothing in the text can anchor the attribution cursor — only the
  // chunk's own commit can. If git ever printed a header, row 2 would pass for the
  // wrong reason.
  const head = (await git("rev-parse", "main")).trim();
  const headered = await transport(repo, MEASURE_BUFFER)("git", {
    argv: ["log", "--patch", "--format=", head],
  }).then((r) => r.stdout);
  assert(
    !headered.split("\n").some((l) => l.startsWith("commit ")),
    "PRECONDITION: the per-commit patch carries no commit header, so only the chunk's own sha anchors the cursor",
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

// ── 5. A chunk read that broke its bound is a refusal naming the bound and the
// commit, never a clean read — on BOTH overflow shapes the executor can hand back.
//
// One commit is the smallest piece this scan can print a patch for, so an oversized
// commit cannot be chunked further and there is nothing left to do but refuse. The
// dangerous failure is the opposite: a chunk whose read died quietly is an empty patch,
// an empty patch parses to no added line, and the scan reports a publish it never
// looked at as clean. The evidence is therefore the REAL executor's rejection — driven
// with a small injected `maxBuffer` over the bulk fixture — beside each scripted shape:
// node's `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`, and `exec.ts`'s `groupKillError` stamp,
// which carries no such code at all. Both must read as the one fact.
{
  await reset();
  for (const tag of ["a", "b"]) await bulkCommit(tag, 1000, 96);
  const listed = await listedCommits(["main"]);
  const MB = 512 * 1024;

  // (a) The real rejection, from a real git that really ran out of room.
  const real = await scanPushRange({
    exec: passThrough,
    cwd: repo,
    toolCwd: repo,
    denylist: await denyOfScan(),
    remoteUrl: githubUrl,
    command: pushCommand(),
    pushVerb: "pu" + "sh",
    maxBuffer: MB,
  });
  assert(real.problems.length > 0, "a chunk read that overflowed is never a clean scan");
  const realReason = real.problems[0]?.reason ?? "";
  assert(
    realReason.includes(OVERFLOW_CAUSE) && realReason.includes(`${String(MB)}-byte`),
    `the refusal names the overflow and the bound that produced it (${realReason.split("\n")[1]?.slice(0, 170)})`,
  );
  assert(
    listed.some((sha) => realReason.includes(sha.slice(0, 9))),
    "and it names the commit whose chunk broke, which is the commit to split",
  );
  assert(
    realReason.includes("smallest piece") && realReason.includes("cannot be split"),
    `and it says why chunking cannot help here (${realReason.split("\n")[1]?.slice(120, 260)})`,
  );
  assert(
    !realReason.includes(TERM) && !/denylist line/i.test(realReason),
    "and an unreadable range cites no denylist line and carries no term",
  );
  assert(
    real.selfRefusal !== false,
    "and the refusal owns its whole sentence, so the renderer adds no subject and no body-file advice",
  );

  // (b) Both scripted shapes, on a range small enough that nothing else could refuse.
  for (const [label, overflow] of [
    ["node's maxBuffer code", maxBufferOverflow()],
    ["the group-kill stamp", groupOverflow()],
  ] as const) {
    await reset();
    await commitOne("small.txt", "a public line\n", "chore: a small commit");
    let asked = 0;
    const exec = ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
      if (isPatchRead(opts.argv ?? [])) {
        asked++;
        return Promise.reject(overflow);
      }
      return passThrough(cmd, opts) as never;
    }) as never;
    const scripted = await scanWith(pushCommand(), exec);
    assert(scripted.problems.length > 0, `${label}: the overflowed chunk is a refusal`);
    assert(
      asked === 1,
      `and the scan stopped at the chunk that broke rather than reading on (${String(asked)} chunk read)`,
    );
    const reason = scripted.problems[0]?.reason ?? "";
    assert(
      reason.includes(OVERFLOW_CAUSE) && reason.includes("buffer"),
      `${label} reads as the same overflow fact (${reason.split("\n")[1]?.slice(0, 150)})`,
    );
    assert(
      scripted.problems[0]?.selfRefusal === true &&
        !reason.includes(["-", "-", "body", "-", "file"].join("")) &&
        !reason.includes(["field", "=", "@", "file"].join("")),
      "and it carries its own subject and remedy, with no body-file advice for a git read",
    );
  }
  await reset();
}

// ── 6. The range cap classifies from the COUNTED TOTAL and says so.
//
// Two arms decide a size refusal and only one is the cap: an overflow is classified from
// the rejection's shape, the cap from the bytes the loop counted. A cap refusal that
// quoted a byte figure no read carried, or that read like an overflow, sends the operator
// to split commits when the fix is to split the push. So the row pins the number the
// refusal quotes against the number the loop counted, at a cap the fixture crosses.
{
  await reset();
  for (const tag of ["a", "b", "c"]) await bulkCommit(tag, 1000, 96);
  const listed = await listedCommits(["main"]);
  const per = [];
  for (const sha of listed) per.push(await chunkBytes(sha));
  // A cap the first chunk clears and the second crosses, so the counted total is the
  // number in the sentence and not a bound no read ever approached.
  const cap = per[0] + 1024;
  assert(
    per.length >= 2 && per[1] !== undefined && per[0] + per[1] > cap,
    `PRECONDITION: the counted total crosses the injected ${String(cap)}-byte cap (${JSON.stringify(per)})`,
  );

  const scan = await scanWith(pushCommand(), passThrough, {
    maxBuffer: 4 * PUSH_SCAN_MAX_BUFFER,
    rangeMaxBytes: cap,
  });
  assert(scan.problems.length > 0, "a range past its cap is refused, never scanned clean");
  const reason = scan.problems[0]?.reason ?? "";
  assert(
    scan.problems[0]?.selfRefusal === true,
    "the cap refusal owns its whole sentence",
  );
  assert(
    !reason.includes(OVERFLOW_CAUSE),
    `and is not worded as an overflow — the two arms are different facts (${reason.split("\n")[1]?.slice(0, 160)})`,
  );
  // The number quoted is the bytes counted, which is at or past the cap and is not the
  // cap itself: a refusal that echoed the cap would be true for any cap and prove the
  // scan counted nothing.
  const quoted = between(reason, CAP_OPEN, CAP_CLOSE);
  assert(
    /^\d+$/.test(quoted) && Number(quoted) >= cap,
    `the refusal quotes the counted total (${quoted}), at or past the cap (${String(cap)})`,
  );
  assert(
    reason.includes(`${String(cap)}-byte`) && reason.includes("cap on one push"),
    "and names the cap it broke as a per-push cap, which is the operator's remedy to act on",
  );
  assert(
    reason.includes((await git("rev-parse", "main")).trim().slice(0, 9)) ||
      reason.includes("main"),
    "and names the range or the ref it refused, so the operator knows which push to split",
  );
  assert(
    !reason.includes(TERM) && !/denylist line/i.test(reason),
    "and a size refusal cites no denylist line and carries no term",
  );
  await reset();
}

cleanup();
process.exit(exit);
