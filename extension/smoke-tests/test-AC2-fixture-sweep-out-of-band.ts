#!/usr/bin/env bun
/**
 * Issue #2719 AC2 — the guard test sweeps the fixtures directory OUT OF BAND, at the
 * top of its own run, deleting only this run's GENERATED_NAMES. That is what carries a leak an
 * in-process hook cannot reach: `lib/verify-kill.sh` SIGKILLs every collected pid after
 * its 2 s grace, and `lib/git-test-env.ts` records the same fact in prose — "A SIGKILL
 * still leaks", with the per-run TMPDIR as the backstop FOR THAT DIRECTORY. This
 * directory has no such backstop, so the only route that can close it is a sweep that
 * runs in a DIFFERENT process from the one that leaked.
 *
 * The AC2 default-route arm (spawn, then signal, then judge the directory from the
 * parent) lives in `test-AC2-fixture-sweep-default-route.ts`: that file proves the
 * SIGKILL leak is real and then asks THIS guard's sweep to clear it. Its arm's fixtures
 * carry a per-parent token (`generated-timing-many-<pid>-2719ac2-<i>.ts`) so a sibling
 * pool job's sweep cannot reap them out from under that file's own judgement, and the
 * names reach this sweep as `argv[2]` — the same reason the guard has to be told them:
 * an out-of-band sweeper only ever knows the names it is given or the list it carries.
 * That is also why the sweep takes a name it was GIVEN rather than one it inferred: a
 * pool sibling owns the files it is still holding, so a pattern is never the selector.
 * *
 * THE SWEEP DELETES THE NAME LIST, NEVER A PREFIX GLOB, and this file is where that
 * distinction is observable. The directory holds 24 committed files — 23
 * `fixture-*`/`allpass-*` plus `interrupt-min.sh` — which the other verify-loop tests
 * each name a subset of, and the pool runs test files in parallel — a glob over the
 * directory would delete a sibling test's input mid-run.
 * So ownership is the selector: `GENERATED_NAMES` is this run's tokenized list, and
 * `STRAY` below is a `generated-timing-*` name that list does NOT carry, planted to be
 * left behind. A sweep
 * written as a prefix glob deletes it and reddens; a sweep over the names keeps it.
 *
 * Every row states the POSITIVE condition: `lib/assert-rig.ts` prints `✓` for truthy, so
 * a message written as failure text prints `✓ FAIL …` and reads green.
 */
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import { GENERATED, HERE, writeGenerated } from "./lib/verify-loop-timing-harness.ts";
import { isAc2Sibling, reapStaleAc2 } from "./lib/ac2-fixture-owners.ts";

const FIXTURES = path.join(HERE, "fixtures", "verify-loop");

/** The committed set the other verify-loop tests name explicitly — 23 `.ts` fixtures
 * plus the `interrupt-min.sh` the pool's own fixture uses. The sweep may not touch a
 * single one of them, and the count is stated rather than assumed. */
const COMMITTED = readdirSync(FIXTURES).filter((f) => /^(fixture-|allpass-)/.test(f));
assert(
  COMMITTED.length === 23,
  `AC2 precondition: the tracked fixtures directory holds the committed fixture-*/allpass-* files the other verify-loop tests name (found ${COMMITTED.length})`,
);

/** The fixed harness roster is used only to set aside names owned by the timing tests.
 * This guard must not delete those shared names while another test is using them. */
const HARNESS_NAMES: string[] = [
  GENERATED.slow6,
  GENERATED.slow2,
  GENERATED.slow1,
  GENERATED.channelsSlow,
  ...GENERATED.many,
  ...GENERATED.tie,
  ...GENERATED.channelsMany,
  GENERATED.halfFast,
  GENERATED.halfSlow,
  GENERATED.additiveSlow,
  ...GENERATED.readMany,
  GENERATED.listSlow,
];

/** Every generated name written by this run carries its own token. The token is also
 * what makes the out-of-band sweep safe when another run is using the same directory. */
const TAG = `${process.pid}-2719ac2`;

function withRunToken(name: string): string {
  return name.replace(/\.ts$/, `-${TAG}.ts`);
}

/** Every name this run can generate and sweep. Read from `GENERATED` rather than spelled,
 * so a rename in the harness cannot leave a name this sweep does not know. */
export const GENERATED_NAMES: string[] = HARNESS_NAMES.map(withRunToken);

/** A name the harness never generates but the loop's own acceptance rules admit —
 * `generated-timing-` prefix, `.ts`, not `-live`. A prefix glob deletes it and is wrong;
 * a sweep over the GENERATED names keeps it. That is the difference AC2's "never a
 * prefix glob" asks for, and this is the only place in the ticket where it is judged.
 *
 * NOT a fixed name: the pool runs sibling test files in parallel, and a fixed scratch
 * name in a shared directory is a file two tests plant, judge and delete over each
 * other. The process id makes it this run's alone, and the `-2719ac2-` tag is what lets
 * the `finally` below find it by the one criterion that is safe — a name this file owns
 * and nothing else writes. It never becomes a loop argument, so the `-live` exclusion is
 * not in play for it. Like every name above, it carries this run's token. */
const STRAY = `generated-timing-stray-not-in-the-list-${TAG}-stray.ts`;

/** Test-only barrier used by the concurrent regression test. It records the names this
 * run planted before either run is allowed to sweep, then holds each run after its sweep
 * so the parent can inspect the other run's files. Normal guard runs do not set this variable. */
const BARRIER = process.env.PI_TEST_FIXTURE_SWEEP_BARRIER;
async function waitForBarrier(file: string, all: string): Promise<void> {
  const dir = BARRIER;
  if (!dir) return;
  while (!existsSync(path.join(dir, file)) && !existsSync(path.join(dir, all))) {
    await Bun.sleep(10);
  }
}
async function concurrentBarrier(planted: string[], keep: string[]): Promise<void> {
  const dir = BARRIER;
  if (!dir) return;
  writeFileSync(
    path.join(dir, `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, tag: TAG, planted, keep }),
  );
  await waitForBarrier(`release-${process.pid}`, "release-all");
}
async function concurrentSweepBarrier(): Promise<void> {
  const dir = BARRIER;
  if (!dir) return;
  writeFileSync(path.join(dir, `${process.pid}.swept`), "swept");
  await waitForBarrier(`cleanup-${process.pid}`, "cleanup-all");
}

/** Remove this file's own scratch. Matched on the tag every name above carries, so nothing
 * this file did not create can be reached: the only other `generated-timing-*` entries in
 * the directory are what the harness' owning sweep has not yet taken. The predicate is
 * asserted, not trusted — a cleanup whose match silently misses is the leak this ticket
 * exists to close, so the row below judges the directory rather than the return value. */
function removeOwnScratch(): void {
  for (const f of readdirSync(FIXTURES)) {
    if (f.startsWith("generated-timing-") && f.includes(TAG)) {
      try {
        rmSync(path.join(FIXTURES, f), { force: true });
      } catch {
        /* named by the assertions below if it survives */
      }
    }
  }
}

/** A leaked name this run was ASKED to clear, as `argv[2]` (comma-separated), on top of
 * the `GENERATED_NAMES` list the guard already owns. The default-route file's arm names carry
 * its pid token, so they are in no list a sibling could name — this seam is what lets the
 * backstop reach them at all.
 *
 * A given name is honoured only if it also carries this concern's AC2 scratch tag
 * (`-2719ac2`; the tag may also end at `.ts`). Two conditions, because each closes a different
 * hole on its own: the tag keeps this sweep from deleting a pool sibling's in-flight input
 * (a `generated-timing-*` name written by another file is not this sweep's to take, even
 * if a caller names it), and being asked keeps two guards running in the same pool from
 * reaping each other's leaked fixtures before their own parent gets to judge them. The
 * shape check is the limit of what it will delete at all, so no path reaches `rmSync` that
 * is not a scratch fixture in this directory. */
const REQUESTED = (process.argv[2] ?? "")
  .split(",")
  .map((n) => n.trim())
  .filter((n) => /^generated-timing-[a-z0-9-]*\.ts$/.test(n) && !n.endsWith("-live.ts"))
  .filter((n) => /-2719ac2(?:-|\.ts$)/.test(n));

/** Every generated-timing-* name in the directory right now. */
function generated(): string[] {
  return readdirSync(FIXTURES).filter((f) => f.startsWith("generated-timing-"));
}

/** A name another live process owns: the fixed harness roster, a sibling concern's tag,
 * or a different live AC2 owner. Dead AC2 owners are not set aside: the reaper should
 * remove them, and if it could not, the judgment below keeps them visible. */
function ownedByAnother(f: string): boolean {
  return (
    HARNESS_NAMES.includes(f) ||
    /-2719ac[13](?:-|\.ts$)/.test(f) ||
    isAc2Sibling(f)
  );
}

/** What this file judges: the directory with the names another job owns set aside.
 * Every one of this file's own names — `STRAY` above — carries this process's pid;
 * names `argv[2]` may bring carry the caller's token and are removed only when explicitly
 * requested. "Clean" here means no name THIS process has any claim on, never an empty
 * directory: a row that counted a sibling's in-flight file would be a judgement about
 * someone else's test. Names with no live owner, including dead or unattributed tags,
 * are still judged. */
function judged(): string[] {
  return generated().filter((f) => !ownedByAnother(f));
}

/** THE OUT-OF-BAND SWEEP. This run's names, plus whatever it was asked to
 * clear, in this process, whatever left them here. `force: true` on a name nothing wrote
 * is a no-op, and a name that cannot be removed is caught here rather than thrown, because
 * this runs first and its job is to clear what it can — the assertions below then judge
 * the directory and name whatever survived. Never a glob, and never a name this process
 * was not GIVEN: a pool sibling owns the files it is still holding, so reaching for one by
 * pattern would delete another job's input mid-run. See the module header. */
export function sweepFixtures(): void {
  const names = new Set([...GENERATED_NAMES, ...REQUESTED]);
  for (const n of names) {
    try {
      rmSync(path.join(FIXTURES, n), { force: true });
    } catch {
      /* a name that cannot be removed is named by the directory assertions below */
    }
  }
}

// ---- 0. Sweep FIRST. Everything below judges the directory this call leaves, which is
// the whole criterion: an out-of-band sweep is something a guard does BEFORE it asks
// whether the directory is clean, because the alternative is reporting a leak from a
// process that had no chance to clear it. Reap dead AC2 owners first; live siblings are
// set aside, while dead-owner leftovers remain judged if removal fails.
reapStaleAc2(FIXTURES);
sweepFixtures();
assert(
  judged().length === 0,
  `AC2: the out-of-band sweep at the top of the guard's run leaves the directory holding none of the GENERATED names (left ${JSON.stringify(judged())})`,
);

// ---- 1. The directory really can hold these names. Without this, "the directory holds
// none of them" is satisfiable by a directory that never accepted one.
{
  const name = withRunToken(GENERATED.tie[0] as string);
  const p = writeGenerated(name, 10);
  assert(
    existsSync(p),
    `AC2 precondition: the fixtures directory accepts a generated-timing-* file (wrote ${name})`,
  );
}

// ---- 2. The sweep removes what a leaked process would have left, and only that.
{
  // Planted directly by this process — not through `writeGenerated` — because a leak is
  // a file sitting in the directory and the sweep must not depend on which writer made
  // it. `writeGenerated`'s own sweep would otherwise be the thing cleaning up, and the
  // judgement would be about the harness rather than about the out-of-band route.
  const planted = [
    withRunToken(GENERATED.many[0] as string),
    withRunToken(GENERATED.many[1] as string),
    withRunToken(GENERATED.slow2),
    withRunToken(GENERATED.channelsSlow),
    STRAY,
  ];
  for (const n of planted) {
    writeFileSync(path.join(FIXTURES, n), '#!/usr/bin/env bun\nconsole.log("planted");\n');
  }
  assert(
    planted.every((n) => n.includes(TAG)),
    `AC2: every planted generated name carries this run's token, so a sibling cannot name it (found ${JSON.stringify(planted)})`,
  );
  const before = generated();
  assert(
    planted.every((n) => before.includes(n)),
    `AC2: the planted generated names are present before the sweep, so the sweep has something to remove (found ${JSON.stringify(before)})`,
  );

  await concurrentBarrier(planted, [STRAY]);
  sweepFixtures();
  await concurrentSweepBarrier();

  const after = judged();
  // POLARITY. `after` is the directory this run judges, with sibling-owned names set
  // aside. STRAY is deliberately NOT in the sweep's list — so its presence is the PASS
  // here, and the empty answer below is the one that must be read off the same array. A
  // row that asserted `after.length === 0` would contradict the row after it and be red
  // in the very state the sweep is correct (`lib/assert-rig.ts` prints `✓` for truthy,
  // so a message and a condition that disagree is a green that lies). What "none of the
  // GENERATED names" means is: the judged directory minus the one name this file owns.
  const leftovers = after.filter((n) => n !== STRAY);
  assert(
    leftovers.length === 0,
    `AC2: after the sweep the directory holds none of the GENERATED names it planted (left ${JSON.stringify(after)}; the only entry is the STRAY this file planted as the non-glob witness)`,
  );
  assert(
    after.includes(STRAY),
    `AC2: the sweep of the GENERATED names leaves a generated-timing-* name outside that list in place, where a prefix glob would have deleted it (left ${JSON.stringify(after)})`,
  );
  const committed = readdirSync(FIXTURES).filter((f) => /^(fixture-|allpass-)/.test(f));
  assert(
    committed.length === 23,
    `AC2: the sweep touched none of the committed fixture-*/allpass-* files (found ${committed.length} of 23)`,
  );
  // This file leaves no trace of its own scratch: the tree it judges must be the tree
  // the pre-push gate sees, and an abandoned `generated-timing-*` here would be the very
  // leak #2719 exists to close. The sweep above cannot take it (that is the point of the
  // assertion), so its owner is the file that planted it.
  removeOwnScratch();
  assert(
    judged().length === 0,
    `AC2: this file ends with the directory it judges holding no generated-timing-* name at all, the STRAY witness included, so a red row above cannot itself be the leak this ticket is about (left ${JSON.stringify(judged())})`,
  );
}

// ---- 3. The route this sweep is the backstop FOR is named, not claimed closed. AC5
// carries the disclosure duty; what this file can judge is the one thing about the route
// that is observable from here: the sibling file exists and runs the SIGKILL arm at all,
// since the sweep below has nothing to clear if no process ever leaked into the directory.
{
  const src = readFileSync(path.join(HERE, "test-AC2-fixture-sweep-default-route.ts"), "utf8");
  assert(
    /SIGKILL/.test(src),
    "AC2: the sibling route file names SIGKILL, the route an in-process hook cannot serve and the one this sweep is the backstop for",
  );
}

// Name the file on the failing path: the smoke pool's digest tail keeps `✗`-containing
// lines (lib/verify-report.sh), so a red run is attributable to this file.
if (exit !== 0) console.log(`✗ ${import.meta.filename.replace(/^.*\//, "")}: see the ✗ rows above`);
process.exit(exit);
