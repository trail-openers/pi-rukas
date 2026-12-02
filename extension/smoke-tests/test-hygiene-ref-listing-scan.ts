/**
 * test-hygiene-ref-listing-scan.ts — the push scan routes a listing failure into a
 * refusal, at both of its seams (#2763 AC4).
 *
 * The listing module decides what an overflow means; the SCAN decides what to do about
 * it, and that is where the two ways this used to go wrong lived. `git rev-list
 * --branches` / `--tags` (and the per-selector read under `--delete`) reported a bound
 * breach as an unreadable clone and, under `--delete`, an empty answer was read as
 * "this push publishes nothing"; `git remote` reported its own breach as a hang and an
 * empty answer as "this clone has no remotes", which sent the scan off to resolve HEAD
 * — a range the command never named, read out as clean.
 *
 * So every row here goes through `scanPushRange` (the scan's own verdict) or
 * `inspectCommand` (what the agent actually sees), never the listing module directly:
 *
 *   - the selector listing runs in bounded pages and a dirty branch it names is still
 *     refused on CONTENT — paging did not replace judging;
 *   - an overflowing listing stops the scan with a self-carrying refusal naming the
 *     overflow, the byte bound and which listing broke, at both seams;
 *   - `--delete` with a selector refuses an empty listing rather than reading it as
 *     publishing nothing;
 *   - an overflowing `git remote` refuses by name rather than falling through to the
 *     HEAD range the empty anchor list used to produce, and the control proves the
 *     same push scans clean when that read answers.
 *
 * Classification and sentence: `test-hygiene-ref-listing-overflow.ts`. Paging:
 * `test-hygiene-ref-listing-paging.ts`. The rig (clones, executor shapes, scripted
 * listings) is shared with both, so all three agree on what "listed and clean" and
 * "listed nothing" mean at the executor seam.
 *
 * Synthetic terms only; the push verb is assembled, never written.
 */

import { pushRemoteNames } from "../src/public-hygiene-push-reads.ts";
import type { ExecFn } from "../src/worktree.ts";
import {
  BRANCHES,
  OVERFLOW_CAUSE,
  branch,
  clearBranches,
  groupOverflow,
  inspectWith,
  maxBufferOverflow,
  pushCommand,
  removeBranch,
  scanWith,
} from "./lib/hygiene-listing-rig.ts";
import { TERM } from "./lib/hygiene-listing-rig.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const OVERFLOW_SHAPES = [
  ["node's maxBuffer code", maxBufferOverflow()],
  ["the killGroup overflow stamp", groupOverflow()],
] as const;

// ── 1. The selector listing: paged, judged, and refused by name when it overflows.
{
  await clearBranches();
  await branch("ov-dirty", `chore: the ov-dirty note about ${TERM}`);
  const command = pushCommand("--branches origin");

  const ok = await scanWith(command);
  assert(
    ok.scanned &&
      ok.argv.some((a) => a[0] === "rev-list" && a.some((w) => w.startsWith("--max-count="))),
    "a --branches push reads the selector in bounded pages",
  );
  const dirty = await inspectWith(command);
  assert(
    dirty?.reason.includes("private-denylist entry matched") === true,
    "and the dirty branch the selector named is still refused on content",
  );
  assert(!dirty.reason.includes(TERM), "and that refusal carries no term");

  for (const [label, err] of OVERFLOW_SHAPES) {
    const listings = { [BRANCHES]: [{ error: err }] };
    const scan = await scanWith(command, { listings });
    assert(!scan.scanned, `a ${label} on the selector listing stops the scan`);
    assert(
      scan.problems.length === 1 && scan.problems[0]?.selfRefusal === true,
      `and the ${label} refusal is a self-carrying problem, not a clause for the generic renderer`,
    );
    const reason = scan.problems[0]?.reason ?? "";
    assert(
      reason.includes(OVERFLOW_CAUSE) && /\d+-byte buffer/.test(reason),
      `the ${label} refusal names the overflow and a byte bound (${reason.slice(95, 200)})`,
    );
    assert(
      reason.includes(BRANCHES),
      "and it names the listing that broke, not the clone as a whole",
    );
    const decision = await inspectWith(command, { listings });
    assert(
      decision?.reason.includes(OVERFLOW_CAUSE) === true,
      `and inspectCommand prints the overflow sentence for the ${label} shape rather than passing`,
    );
    assert(!decision.reason.includes(TERM), `and the ${label} refusal carries no term`);
    assert(
      !decision.reason.includes("could not be listed. The push") &&
        !decision.reason.includes(["-", "-", "body", "-", "file"].join("")),
      `and the ${label} sentence is not wrapped in the generic push subject and body-file remedy`,
    );
  }

  // The never-clean rule at the scan's own seam: under `--delete` the scan already
  // decided to read the category, so a listing that answered no commit at all is a
  // listing it never read.
  const deleteEmpty = await scanWith(pushCommand("origin --delete gone --branches"), {
    listings: { [BRANCHES]: [{ stdout: "" }] },
  });
  assert(
    !deleteEmpty.scanned && deleteEmpty.problems.length === 1,
    "under --delete with a selector, an empty listing is refused rather than read as publishing nothing",
  );
  const deleteOverflow = await scanWith(pushCommand("origin --delete gone --branches"), {
    listings: { [BRANCHES]: [{ error: groupOverflow() }] },
  });
  assert(
    !deleteOverflow.scanned && (deleteOverflow.problems[0]?.reason ?? "").includes(OVERFLOW_CAUSE),
    "the per-selector read under --delete overflows into the named refusal too",
  );
  await clearBranches();
}

// ── 2. The remotes listing has no page shape, so its overflow is refused by name.
{
  const deps = { exec: (() => Promise.resolve({ stdout: "" })) as unknown as ExecFn, cwd: "." };
  for (const [label, err] of OVERFLOW_SHAPES) {
    const listed = await pushRemoteNames(deps, async () => {
      throw err;
    });
    assert(
      listed.names.length === 0 && listed.selfRefusal === true,
      `a ${label} on the remotes read is a self-carrying refusal, not a clone with no remotes`,
    );
    const problem = listed.problem ?? "";
    assert(
      problem.includes(OVERFLOW_CAUSE) && /\d+-byte buffer/.test(problem),
      `and the ${label} remotes refusal names the overflow and the byte bound (${problem.slice(85, 210)})`,
    );
    assert(
      !problem.includes("timed out"),
      `and a ${label} overflow is no longer worded as a hang — the conflation this row retires`,
    );
    assert(problem.includes("remote"), "and it names which listing broke");
  }
  const hung = await pushRemoteNames(deps, () => new Promise<{ stdout: string }>(() => {}));
  assert(
    (hung.problem ?? "").includes("timed out") && !(hung.problem ?? "").includes(OVERFLOW_CAUSE),
    "an executor that never settles keeps the timed-out sentence, and is never an overflow",
  );
  const refused = await pushRemoteNames(deps, async () => {
    throw Object.assign(new Error("Command failed: git"), {
      code: 128,
      killed: false,
      signal: null,
    });
  });
  assert(
    refused.names.length === 0 &&
      refused.problem !== undefined &&
      refused.selfRefusal === undefined,
    "git refusing the remotes read is a problem, never an empty clone, and keeps its own clause",
  );
}

// ── 3. Through the scan: an overflowing remotes read refuses, and the control scans clean.
{
  await branch("ov-clean", "chore: a public note");
  const command = pushCommand("origin ov-clean");
  const overflowScan = await scanWith(command, { remotes: { error: maxBufferOverflow() } });
  assert(
    !overflowScan.scanned &&
      overflowScan.problems.length === 1 &&
      overflowScan.problems[0]?.selfRefusal === true &&
      (overflowScan.problems[0]?.reason ?? "").includes(OVERFLOW_CAUSE),
    "the scan refuses an overflowing remotes read by name rather than resolving HEAD from an empty anchor list",
  );
  const clean = await scanWith(command);
  assert(
    clean.scanned && clean.problems.length === 0,
    "control: the same push scans clean when the remotes read answers",
  );
  const verdict = await inspectWith(command, { remotes: { error: groupOverflow() } });
  assert(
    verdict?.reason.includes(OVERFLOW_CAUSE) === true,
    "and the hook-level verdict is the overflow refusal, not a clean pass",
  );
  await removeBranch("ov-clean");
}

process.exit(exit);
