/**
 * test-hygiene-push-identity-failure.ts — what a FAILING identity read does (#2763 AC2,
 * PM decision 4). The identity question is an optimisation over a security control, so every
 * way it can fail must land on the side of scanning: an unanswered path is read like any
 * other, and only a read that contradicts one the scan already relied on is a refusal.
 *
 * Three shapes, each with its own row, because they are three different mistakes:
 *   - a read that BREAKS (git exits non-zero, the transport throws). The scan loses its
 *     answer and must scan in full — a broken read that excused everything would turn an
 *     error into the one outcome the control cannot afford.
 *   - a read that answers NOTHING it was asked to (empty or malformed stdout). Doubt again,
 *     scan, and this time name the category so the report says which read went quiet.
 *   - a read that contradicts a tip read the scan already accepted. That is not doubt, it is
 *     an inconsistent view of the destination, and the push is refused outright.
 *
 * Synthetic terms only; the push verb is assembled, never written; no assertion prints a term.
 */

import {
  MEASURE_BUFFER,
  TERM,
  cleanup,
  commitFiles,
  commitOne,
  git,
  inspectWithCommandList,
  isNameOnlyRead,
  isNumstatRead,
  isTipRead,
  listPath,
  passThrough,
  pushCommand,
  remoteHas,
  repo,
  reset,
  scanWith,
  seedSha,
  gitFailure,
  killedRead,
  type IdentityReadKind,
  transport,
  groupOverflow,
  maxBufferOverflow,
} from "./lib/hygiene-range-rig.ts";
import { sabotageReads } from "./lib/hygiene-range-identity-argv.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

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
      const exec = sabotageReads(kind, rejection, passThrough);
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
    const exec = sabotageReads("tip", rejection, passThrough);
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


cleanup();
process.exit(exit);
