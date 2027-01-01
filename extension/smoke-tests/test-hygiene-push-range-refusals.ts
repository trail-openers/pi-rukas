/**
 * test-hygiene-push-range-refusals.ts — the chunked outgoing-patch read REFUSES when it
 * could not read, and the refusal says which of the three size arms fired (#2763 AC5, PM
 * decisions 2, 3 and 6).
 *
 * A chunked read has three ways to fail and each has a way to be wrong that a verdict
 * hides. All three are pinned on what the production scan returned:
 *
 *   - **a chunk read that broke its byte bound** is a refusal, never a clean read. One
 *     commit is the smallest piece git prints a patch for, so an oversized commit cannot
 *     be chunked further; the sentence names the bound, the commit, and that chunking
 *     cannot help. The evidence is the REAL executor's rejection over a bulk fixture,
 *     beside each scripted overflow shape — node's `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`
 *     and `exec.ts`'s `groupKillError` stamp, which carries no such code at all. Both
 *     must read as the one fact.
 *   - **the range cap** classifies from the COUNTED TOTAL, not from any read's bound, and
 *     its refusal is self-carrying: the figure it quotes is the number the loop counted,
 *     never an echo of the cap.
 *   - **a chunk read the wall clock killed** is refused too — and must NOT borrow the
 *     overflow's sentence, because a killed read broke no byte bound and quoting one
 *     sends the operator to split commits to fix a machine that was merely slow.
 *
 * The content-judging, attribution and exclusion rows are
 * `test-hygiene-push-range-scan.ts`; the argv shapes are
 * `test-hygiene-push-range-argv.ts`; the listing module's own classifier and sentence
 * are `test-hygiene-ref-listing-overflow.ts`.
 *
 * Synthetic terms only; the push verb is assembled, never written.
 */

import { scanPushRange } from "../src/public-hygiene-push.ts";
import { PUSH_SCAN_MAX_BUFFER } from "../src/public-hygiene-scan.ts";
import {
  FORMAT_TERMINATOR,
  OVERFLOW_CAUSE,
  PATCH_FLAG,
  TERM,
  bulkCommit,
  chunkBytes,
  cleanup,
  commitOne,
  denyOfScan,
  git,
  githubUrl,
  groupOverflow,
  isPatchRead,
  listedCommits,
  maxBufferOverflow,
  passThrough,
  patchBytesOf,
  pushCommand,
  repo,
  reset,
  scanWith,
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

/** The refusal's own subject, and the clause that follows it, both assembled. */
const SUBJECT = ["The ", "added lines of the outgoing range"].join("");
const OVERFLOW_OPENER = [SUBJECT, " could not be read"].join("");

/** The verb a scan dep needs, assembled: this file never writes the word itself. */
const VERB = ["pu", "sh"].join("");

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
    pushVerb: VERB,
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
    // The subject appears EXACTLY ONCE. A self-carrying refusal is printed verbatim, so a
    // sentence that composed this module's own "The " opener onto the shared subject printed
    // "The the added lines of the outgoing range …" — and an assertion that only asked
    // whether the subject appeared at all could not see the doubled article.
    assert(
      reason.split(SUBJECT).length === 2 &&
        reason.includes(OVERFLOW_OPENER) &&
        !reason.includes(["The", "the"].join(" ")),
      `and the refusal opens with its subject, capitalised and once only, carrying no doubled article (${reason.split("\n")[1]?.slice(0, 90)})`,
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
  assert(scan.problems[0]?.selfRefusal === true, "the cap refusal owns its whole sentence");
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
    reason.includes((await git("rev-parse", "main")).trim().slice(0, 9)) || reason.includes("main"),
    "and names the range or the ref it refused, so the operator knows which push to split",
  );
  assert(
    !reason.includes(TERM) && !/denylist line/i.test(reason),
    "and a size refusal cites no denylist line and carries no term",
  );
  await reset();
}

// ── 7. A chunk read the wall clock killed is refused, and NEVER reportable as clean.
//
// The other failure this chunked read has is time rather than bytes: a chunk whose git
// never came back. It is refused for the same reason an overflow is — a read that died
// yields no added line, and a scan that called that clean reported a publish it had
// never looked at. What it must NOT do is borrow the overflow's sentence: a killed read
// broke no byte bound, and a refusal quoting one would send the operator to split
// commits to fix a machine that was merely slow. So the row pins both halves: refused,
// and silent about bytes.
{
  await reset();
  for (const tag of ["a", "b", "c"])
    await commitOne(`t${tag}.txt`, "a public line\n", `chore: commit ${tag}`);
  const listed = await listedCommits(["main"]);
  const killed = Object.assign(new Error("spawned git was killed"), {
    killed: true,
    timedOutKill: true,
    signal: "SIGKILL",
    code: null,
  });
  let chunkReads = 0;
  const exec = ((cmd: string, opts: { argv?: string[]; cwd?: string; timeout?: number }) => {
    if (isPatchRead(opts.argv ?? [])) {
      chunkReads++;
      // The bound the scan handed the read is the row's own premise: a read that was
      // never given a clock could not have been killed by one.
      if (typeof opts.timeout !== "number" || opts.timeout <= 0)
        return passThrough(cmd, opts) as never;
      return Promise.reject(killed) as never;
    }
    return passThrough(cmd, opts) as never;
  }) as never;
  const scan = await scanWith(pushCommand(), exec);
  assert(scan.problems.length > 0, "a chunk read the clock killed is never a clean scan");
  assert(
    chunkReads === 1,
    `and the scan stopped at the chunk that died rather than reading on (${String(chunkReads)} of ${String(listed.length)} chunks)`,
  );
  const reason = scan.problems[0]?.reason ?? "";
  assert(
    !reason.includes(OVERFLOW_CAUSE) && !reason.includes("-byte"),
    `the refusal claims no byte bound for a read that broke no byte bound (${reason.split("\n").slice(1)[0]?.slice(0, 140)})`,
  );
  assert(
    reason.includes("could not be read"),
    "and it still says plainly that the added lines could not be read",
  );
  // The chunks read BEFORE the one that died were genuinely read, and their texts are
  // legitimately reported — the invariant is that the dead chunk and everything after it
  // contributed nothing, so a range nobody finished reading can never come back clean.
  assert(
    listed.slice(1).every((sha) => !scan.texts.some((t) => t.location.includes(sha.slice(0, 9)))),
    "and no text is attributed to the dead chunk or to any chunk after it",
  );
  await reset();
}

// ── 8. A multi-commit range whose total overflows is named AS A RANGE.
//
// The first read is a REAL whole-range git read that overflows even though every
// individual commit fits the same bound; the confirming reads measure each commit
// on its own. The refusal must describe the aggregate read, not blame one commit.
{
  await reset();
  await bulkCommit("range-a", 300, 48);
  await bulkCommit("range-b", 300, 48);
  const listed = await listedCommits(["main"]);
  const tip = listed[0] ?? "main";
  const sizes: number[] = [];
  for (const sha of listed) sizes.push(await patchBytesOf([`${sha}^!`]));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const wholeRangeBytes = await patchBytesOf([tip]);
  const maxBuffer = Math.max(...sizes) + 1;
  assert(
    listed.length === 2 &&
      wholeRangeBytes === total &&
      total > maxBuffer &&
      sizes.every((size) => size < maxBuffer),
    `PRECONDITION: the real whole-range read is ${String(wholeRangeBytes)} bytes; each commit fits ${String(maxBuffer)} bytes while their total does not`,
  );
  let patchReads = 0;
  const exec = ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    if (isPatchRead(opts.argv ?? [])) {
      patchReads++;
      if (patchReads === 1) {
        // Drive a REAL whole-range read through the same executor. The per-commit
        // confirmation reads below must each fit even though their total does not.
        return passThrough(cmd, {
          ...opts,
          argv: ["log", PATCH_FLAG, FORMAT_TERMINATOR, tip, "--not", "--remotes"],
        }) as never;
      }
    }
    return passThrough(cmd, opts) as never;
  }) as never;
  const scan = await scanWith(pushCommand(), exec, { maxBuffer });
  const reason = scan.problems[0]?.reason ?? "";
  assert(scan.problems.length > 0, "an overflowing range is refused, never scanned clean");
  assert(
    patchReads === listed.length + 1,
    `the failed range read is confirmed by one single-commit read per commit (${String(patchReads)} reads)`,
  );
  assert(
    reason.includes(`${String(listed.length)} commits`) &&
      reason.includes(listed[0]?.slice(0, 9) ?? "") &&
      reason.includes(listed[listed.length - 1]?.slice(0, 9) ?? ""),
    `the refusal names the range's first and last commit and count (${reason.split("\n")[1]?.slice(0, 240)})`,
  );
  assert(
    reason.includes(`${String(maxBuffer)}-byte`) && reason.includes(`${String(total)} bytes`),
    `the refusal states both the read buffer and the measured range total (${reason.split("\n")[1]?.slice(0, 240)})`,
  );
  assert(
    reason.includes("smaller consecutive ranges") &&
      reason.includes("git push <remote> <ref>") &&
      reason.includes("git push origin <ref>") &&
      !reason.includes("git push origin <base>..<head>"),
    "the remedy names smaller consecutive pushes and plain refspecs, never a revision range as a refspec",
  );
  assert(
    !reason.includes("one commit is the smallest piece") &&
      !reason.includes(`for commit ${listed[0]?.slice(0, 9) ?? ""}`),
    "the aggregate refusal does not blame one commit or say it cannot be split",
  );
  assert(scan.problems[0]?.selfRefusal === true, "the range refusal remains self-contained");
  assert(
    !reason.includes("PI_ENSEMBLE_PUBLIC_HYGIENE"),
    "the working smaller-range remedy is not replaced by the operator override",
  );

  const alwaysOverflow = ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    if (isPatchRead(opts.argv ?? [])) return Promise.reject(maxBufferOverflow()) as never;
    return passThrough(cmd, opts) as never;
  }) as never;
  const closed = await scanWith(pushCommand(), alwaysOverflow, { maxBuffer });
  assert(
    closed.problems.length > 0,
    "a failed confirming read remains a refusal rather than an unchecked pass",
  );
  await reset();
}

// ── 9. A single-commit range still names that commit when its own read overflows.
{
  await reset();
  await bulkCommit("single", 1000, 96);
  const [single] = await listedCommits(["main"]);
  const scan = await scanWith(pushCommand(), passThrough, { maxBuffer: 512 * 1024 });
  const reason = scan.problems[0]?.reason ?? "";
  assert(scan.problems.length > 0, "an oversized single commit is refused");
  assert(
    reason.includes(`for commit ${single?.slice(0, 9) ?? ""}`),
    `the single-commit refusal still names the commit (${reason.split("\n")[1]?.slice(0, 180)})`,
  );
  assert(!reason.includes("2 commits"), "the single-commit refusal is not mislabeled as a range");
  assert(
    reason.includes("measured") && reason.includes("524288"),
    "the single-commit overflow states its buffer and measured lower bound",
  );
  await reset();
}

// ── 10. A kill during confirmation stays a kill, not a range-size refusal.
{
  await reset();
  await commitOne("confirm-a.txt", "first public line\n", "chore: confirm a");
  await commitOne("confirm-b.txt", "second public line\n", "chore: confirm b");
  let patchReads = 0;
  const killed = Object.assign(new Error("confirmation git was killed"), {
    killed: true,
    timedOutKill: true,
    signal: "SIGKILL",
    code: null,
  });
  const exec = ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    if (isPatchRead(opts.argv ?? [])) {
      patchReads++;
      if (patchReads === 1) return Promise.reject(maxBufferOverflow()) as never;
      return Promise.reject(killed) as never;
    }
    return passThrough(cmd, opts) as never;
  }) as never;
  const scan = await scanWith(pushCommand(), exec);
  const reason = scan.problems[0]?.reason ?? "";
  assert(scan.problems.length > 0, "a failed confirmation remains a refusal");
  assert(
    !reason.includes(OVERFLOW_CAUSE) && !reason.includes("-byte"),
    `the confirmation kill is not reclassified as an overflow (${reason.split("\n")[1]?.slice(0, 180)})`,
  );
  assert(
    reason.includes("could not be read"),
    "the confirmation failure still names the unreadable read",
  );
  await reset();
}

// ── 11. Confirmation totals are UTF-8 bytes, not JavaScript string length.
{
  await reset();
  await commitOne("unicode-a.txt", "first\n", "chore: unicode a");
  await commitOne("unicode-b.txt", "second\n", "chore: unicode b");
  const patch = `${"a".repeat(400)}${"é".repeat(100)}`;
  const bytes = Buffer.byteLength(patch, "utf8");
  assert(
    bytes === 600 && bytes < 1000 && bytes * 2 > 1000,
    "the Unicode fixture crosses the byte bound",
  );
  let patchReads = 0;
  const exec = ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    if (isPatchRead(opts.argv ?? [])) {
      patchReads++;
      if (patchReads === 1) return Promise.reject(maxBufferOverflow()) as never;
      return Promise.resolve({ stdout: patch }) as never;
    }
    return passThrough(cmd, opts) as never;
  }) as never;
  const scan = await scanWith(pushCommand(), exec, { maxBuffer: 1000 });
  const reason = scan.problems[0]?.reason ?? "";
  assert(scan.problems.length > 0, "an unreadable Unicode range is refused");
  assert(patchReads === 3, "the range overflow is confirmed by two single-commit reads");
  assert(
    reason.includes(`measured range total was ${String(bytes * 2)} bytes`),
    `the refusal reports UTF-8 bytes rather than UTF-16 code units (${reason.split("\n")[1]?.slice(0, 240)})`,
  );
  await reset();
}

cleanup();
process.exit(exit);
