/**
 * test-hygiene-push-identity-tip.ts — the identity rule compares against ONE tip: the
 * TARGET remote's, resolved as an object id, or it compares against nothing (#2763 AC2, AC9;
 * PM decision 4).
 *
 * The excuse is earned only against the commit the destination branch points at in THIS
 * clone's remote-tracking namespace. Two ways that goes wrong, and each has its own row:
 *
 *   - the wrong remote. Content identical to ANOTHER remote's tip — a private forge, a
 *     backup — is not public just because some remote holds it, and a rule that asked every
 *     remote-tracking ref would excuse a publish to the public forge on the word of a
 *     private one. This is also why the range exclusion and the identity question are
 *     different reads: `--not --remotes` asks which COMMITS are already anywhere, this
 *     asks what CONTENT the destination holds.
 *   - a tip that is not an object id. `rev-parse --verify --quiet` answers an absent ref
 *     with NOTHING, and a git that echoes its options or warns answers with text. Treating
 *     any non-empty stdout as a tip compares every path against a tree nobody named;
 *     treating an empty answer as "the empty tree" excuses a whole commit against nothing.
 *     Both are doubt, and doubt scans.
 *
 * Synthetic terms only; the push verb is assembled, never written; no assertion prints a term.
 */

import {
  TERM,
  cleanup,
  commitFiles,
  commitOne,
  git,
  inspectWithCommandList,
  isTipRead,
  listPath,
  passThrough,
  pushCommand,
  remoteHas,
  reset,
  scanWith,
  seedSha,
} from "./lib/hygiene-range-rig.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

/** The dirty content the rows plant at a path the target remote does not hold. */
const DIRTY = `endpoint = ${TERM}\n`;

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

// ── 6. A tip that is not an object id, and a tip that is nothing at all.
{
  // A TIP THAT IS NOT AN OBJECT ID. `--quiet` makes an absent ref an empty answer, and a
  // git that echoes its own options, prints a warning, or resolves something that is not a
  // commit prints text. Treating any non-empty stdout as a tip compares every path against
  // a tree nobody named, and excuses against it. This row makes the tip read ANSWER with a
  // string, and the range must still be scanned and still refused on its content.
  await commitOne("first.txt", `token = ${TERM}\n`, "chore: a commit whose tip read will be spoofed");
  const spoofed = ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    const x = opts?.argv ?? [];
    if (isTipRead(x)) return Promise.resolve({ stdout: "usage: git rev-parse [<options>] <args>\n" });
    return passThrough(cmd, opts) as never;
  }) as unknown as typeof passThrough;
  const spoofedScan = await scanWith(pushCommand(), spoofed);
  assert(
    spoofedScan.texts.some((x) => x.text.includes(TERM)),
    "a tip read whose stdout is not an object id is a doubt, and a doubt scans every line",
  );
  assert(
    spoofedScan.problems.length === 0,
    "and it is a doubt rather than a refusal of its own — the patch read still read the range",
  );
  const spoofedGuard = await inspectWithCommandList(pushCommand(), spoofed, listPath);
  assert(
    spoofedGuard !== undefined && (spoofedGuard.reason ?? "").includes("first.txt"),
    "and the dirty line in it is still refused on its content",
  );
  await reset();

  // THE EMPTY ANSWER, the ordinary case of a branch the destination has never seen. Under
  // `--quiet` an absent ref prints nothing, and "nothing" must not become "the empty tree":
  // the range is scanned, not excused as a commit whose whole tree equals a tree of nothing.
  await commitOne("first.txt", `token = ${TERM}\n`, "chore: a commit on a branch the remote lacks");
  const headSha = (await git("rev-parse", "HEAD")).trim();
  await git("branch", "-f", "unseen", headSha);
  const emptyTip = ((cmd: string, opts: { argv?: string[]; cwd?: string }) => {
    const x = opts?.argv ?? [];
    if (isTipRead(x)) return Promise.resolve({ stdout: "" });
    return passThrough(cmd, opts) as never;
  }) as unknown as typeof passThrough;
  const emptyScan = await scanWith(pushCommand("origin unseen"), emptyTip);
  assert(
    emptyScan.texts.some((x) => x.text.includes(TERM)),
    "an empty tip answer scans the range rather than excusing it against an empty tree",
  );
}


cleanup();
process.exit(exit);
