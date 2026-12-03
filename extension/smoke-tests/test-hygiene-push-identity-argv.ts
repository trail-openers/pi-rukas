/**
 * test-hygiene-push-identity-argv.ts — the identity reads' ARGV, and the exclusion they
 * must not narrow (#2763 AC2, AC7; PM decision 4).
 *
 * The behaviour of the identity rule is pinned by `test-hygiene-push-identity.ts`: which
 * lines are excused and which are refused. This file pins the OTHER half — the shape of
 * the git calls the rule makes — because each flag is where a silent widening would live
 * and none of them changes a verdict on a well-behaved fixture:
 *
 *   - `--no-renames` on both tree reads. Without it git answers a rename as a rename, and
 *     a path that only MOVED looks unchanged on one side of it — an excuse for content the
 *     destination never held under that name.
 *   - the `--` terminator after the revisions. These reads take a tip sha and a commit sha
 *     a refspec could reach; without the terminator a value that begins with `-` arrives as
 *     a git option rather than a revision.
 *   - the tip resolved ONCE per range, in `rev-parse --verify --quiet` form, and never with
 *     the terminator flag the rev-parse canary forbids.
 *   - one tree diff per commit that the destination's tree does not already equal, so the
 *   answer is about the commit whose chunk is being read and not borrowed from its neighbour.
 *   - `--not --remotes` still on EVERY chunk read. That is the range-wide exclusion of
 *     already-published COMMITS — a different rule from this one, and a scan that traded it
 *     for the identity comparison would rescan public commits instead of excusing public
 *     paths.
 *
 * The push verb is assembled, never written; no term is printed by any assertion here.
 */

import {
  MEASURE_BUFFER,
  cleanup,
  commitFiles,
  commitOne,
  git,
  isNameOnlyRead,
  isNumstatRead,
  isPatchRead,
  isTipRead,
  listedCommits,
  passThrough,
  pushCommand,
  remoteHas,
  reset,
  scanWith,
} from "./lib/hygiene-range-rig.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

/** The three identity argv shapes plus the chunk reads, recorded in one pass. */
function identityRecorder() {
  const argv: Record<"tip" | "nameOnly" | "numstat" | "patch", string[][]> = {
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

{
  await reset();
  // Two commits that each ADD a path, on a tip that holds neither — so the tree reads are
  // genuinely asked of both, and the counts below describe reads that happened rather than
  // a scan that took the whole-tree shortcut for want of a differing path.
  await commitFiles([["stable.txt", "a public line\n"]], "chore: a file the tip holds");
  const tip = (await git("rev-parse", "HEAD")).trim();
  await remoteHas(tip);
  await commitOne("added.txt", "a public line\n", "chore: add a second file");
  await commitOne("third.txt", "a public line\n", "chore: add a third file");
  const listed = await listedCommits(["main"]);
  const rec = identityRecorder();
  const scan = await scanWith(pushCommand(), rec.exec);
  assert(scan.scanned && scan.problems.length === 0, "the two-commit range scanned clean");
  assert(
    listed.length === 2,
    `the range lists the two commits the row built (${String(listed.length)})`,
  );

  // The tip: ONE resolve for the range, in the bounded argv form, no terminator flag.
  assert(
    rec.argv.tip.length === 1,
    `the destination's tip was resolved once for the range, not per commit (${String(rec.argv.tip.length)} for ${String(listed.length)} commits)`,
  );
  assert(
    rec.argv.tip[0]?.[0] === "rev-parse" &&
      rec.argv.tip[0]?.[1] === "--verify" &&
      rec.argv.tip[0]?.[2] === "--quiet",
    `and the tip read is the bounded argv form (${JSON.stringify(rec.argv.tip[0])})`,
  );
  assert(
    String(rec.argv.tip[0]?.[3] ?? "").startsWith("refs/remotes/origin/") &&
      String(rec.argv.tip[0]?.[3] ?? "").endsWith("^{commit}"),
    "and it names the TARGET remote's ref, peeled to a commit — not a tag object, not another remote",
  );
  assert(
    rec.argv.tip.every((a) => !a.includes("--end-of-options")),
    "and no rev-parse of this scan carries the terminator flag the canary forbids",
  );

  // The tree reads: one diff per commit the destination does not already equal, each with
  // both flags and both terminators.
  // One diff per commit that is NOT already the destination's tree, and at least one: a
  // commit whose tree equals the tip's is answered without a per-path read, so the count
  // below is a bound rather than a fixed number and the assertion that gives it teeth is
  // the one after it, which reads each commit's own sha out of its own argv.
  assert(
    rec.argv.nameOnly.length >= 1 && rec.argv.nameOnly.length <= listed.length,
    `one tree diff per commit the destination's tree does not already equal (${String(rec.argv.nameOnly.length)} of ${String(listed.length)})`,
  );
  assert(
    new Set(rec.argv.nameOnly.map((a) => a.find((w) => listed.includes(w)))).size ===
      rec.argv.nameOnly.length,
    "and no two tree reads share a commit — each answer is about the commit whose chunk is read",
  );
  assert(
    rec.argv.nameOnly.every((a) => a.includes("--no-renames") && a.includes("--name-only")),
    "every tree diff is the --no-renames --name-only form, so a rename stays a delete plus an add",
  );
  assert(
    rec.argv.numstat.every((a) => a.includes("--numstat") && a.includes("--no-renames")),
    "and the per-path counts are read --numstat with renames kept apart",
  );
  assert(
    rec.argv.nameOnly.every((a) => a[a.length - 1] === "--") &&
      rec.argv.numstat.every((a) => a[a.length - 1] === "--"),
    "and every tree read terminates its revisions with --, so a sha cannot grow a git option",
  );
  assert(
    rec.argv.nameOnly.every((a) => a.includes(tip) && a.some((w) => listed.includes(w))),
    "and each diff compares the destination's tip against the commit whose chunk is being read",
  );

  // The exclusion the identity rule must NOT narrow: range-wide, on every chunk read.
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
