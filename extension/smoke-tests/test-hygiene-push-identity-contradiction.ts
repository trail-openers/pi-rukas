/**
 * test-hygiene-push-identity-contradiction.ts — when the identity reads DISAGREE with each
 * other (#2763 AC2). The scan-level rows ask what the guard reports and what it cites; these
 * ask the narrower question of what an inconsistent view of the destination means.
 *
 * A tree read that contradicts the tip the scan already accepted is not doubt. Doubt means
 * "no answer", and the caller's rule for no answer is to scan every line — safe, and the
 * normal case. Contradiction means the scan holds two answers to the same question, and
 * neither can be trusted to be the destination's: git diff of the tip against the commit
 * naming a path the tip read says nothing of, or printing rows the tip cannot produce. There
 * is no safe reading of that, and the push is refused outright rather than classified.
 *
 * Synthetic terms only; the push verb is assembled, never written; no assertion prints a term.
 */

import {
  MEASURE_BUFFER,
  TERM,
  TERM_B,
  cleanup,
  commitFiles,
  commitOne,
  git,
  gitFailure,
  killedRead,
  groupOverflow,
  maxBufferOverflow,
  inspectWithCommandList,
  isNameOnlyRead,
  isNumstatRead,
  isTipRead,
  listPath,
  listPathB,
  passThrough,
  pushCommand,
  remoteHas,
  repo,
  reset,
  scanWith,
  seedSha,
  transport,
} from "./lib/hygiene-range-rig.ts";
import { parseChunk } from "../src/public-hygiene-chunk.ts";
import type { PublishText } from "../src/public-hygiene-types.ts";
import { identityAnswerFor } from "./lib/hygiene-identity-answer.ts";
import { sabotageReads } from "./lib/hygiene-range-identity-argv.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

/** The dirty content, and the public content it sits beside. */
const DIRTY = `endpoint = ${TERM}\n`;
const PUBLIC = "a public line\n";

// ── 7. A tree read that contradicts the tip read is a PROBLEM, not doubt. `git diff`
// printing its own "not a git repository" for a repository whose tip just resolved is not
// "the comparison found nothing" — a scan that read it that way would excuse the whole
// commit. The guard turns it into a refusal that says the range could not be checked.
{
  for (const kind of ["nameOnly", "numstat"] as const) {
    await reset();
    await commitOne("notes/new.md", PUBLIC, "chore: add a clean note");
    const exec = sabotageReads(kind, gitFailure("fatal: not a git repository", 128), passThrough);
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
  assert(
    !reason.includes("a-first.txt"),
    "and it does not blame the path the destination already holds",
  );
  assert(reason.includes(sha.slice(0, 9)), "and it names the commit that actually added the line");
  assert(!reason.includes(TERM) && !reason.includes(TERM_B), "and it names no term");
  assert(/denylist line 2\b/.test(reason), "and the denylist entry by line number");
  await reset();
}


cleanup();
process.exit(exit);
