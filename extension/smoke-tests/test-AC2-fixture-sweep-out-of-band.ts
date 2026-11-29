#!/usr/bin/env bun
/**
 * Issue #2719 AC2 — the guard test sweeps the fixtures directory OUT OF BAND, at the
 * top of its own run, deleting only the GENERATED names. That is what carries a leak an
 * in-process hook cannot reach: `lib/verify-kill.sh` SIGKILLs every collected pid after
 * its 2 s grace, and `lib/git-test-env.ts` records the same fact in prose — "A SIGKILL
 * still leaks", with the per-run TMPDIR as the backstop FOR THAT DIRECTORY. This
 * directory has no such backstop, so the only route that can close it is a sweep that
 * runs in a DIFFERENT process from the one that leaked.
 *
 * The AC2 default-route arm (spawn, then signal, then judge the directory from the
 * parent) lives in `test-AC2-fixture-sweep-default-route.ts`: that file proves the
 * SIGKILL leak is real and then asks THIS guard's sweep to clear it.
 *
 * THE SWEEP DELETES THE NAME LIST, NEVER A PREFIX GLOB, and this file is where that
 * distinction is observable. The directory holds 24 committed `fixture-*`/`allpass-*`
 * files that the other verify-loop tests name explicitly, and the pool runs test files
 * in parallel — a glob over the directory would delete a sibling test's input mid-run.
 * So ownership is the selector: `GENERATED` is the list, and `STRAY` below is a
 * `generated-timing-*` name that list does NOT carry, planted to be left behind. A sweep
 * written as a prefix glob deletes it and reddens; a sweep over the names keeps it.
 *
 * Every row states the POSITIVE condition: `lib/assert-rig.ts` prints `✓` for truthy, so
 * a message written as failure text prints `✓ FAIL …` and reads green.
 */
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import { GENERATED, HERE, writeGenerated } from "./lib/verify-loop-timing-harness.ts";

const FIXTURES = path.join(HERE, "fixtures", "verify-loop");

/** The committed set the other verify-loop tests name explicitly — 23 `.ts` fixtures
 * plus the `interrupt-min.sh` the pool's own fixture uses. The sweep may not touch a
 * single one of them, and the count is stated rather than assumed. */
const COMMITTED = readdirSync(FIXTURES).filter((f) => /^(fixture-|allpass-)/.test(f));
assert(
  COMMITTED.length === 23,
  `AC2 precondition: the tracked fixtures directory holds the committed fixture-*/allpass-* files the other verify-loop tests name (found ${COMMITTED.length})`,
);

/** Every name the harness can generate. Read from `GENERATED` rather than spelled, so a
 * rename in the harness cannot leave a name this sweep does not know. */
export const GENERATED_NAMES: string[] = [
  GENERATED.slow6,
  GENERATED.slow2,
  GENERATED.slow1,
  GENERATED.channelsSlow,
  ...GENERATED.many,
  ...GENERATED.tie,
  ...GENERATED.channelsMany,
];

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
 * not in play for it. */
const TAG = `${process.pid}-2719ac2`;
const STRAY = `generated-timing-stray-not-in-the-list-${TAG}.ts`;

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

/** Every generated-timing-* name in the directory right now. */
function generated(): string[] {
  return readdirSync(FIXTURES).filter((f) => f.startsWith("generated-timing-"));
}

/** THE OUT-OF-BAND SWEEP. The names the harness owns, in this process, whatever left
 * them here. `force: true` on a name nothing wrote is a no-op, and a name that cannot be
 * removed is caught here rather than thrown, because this runs first and its job is to
 * clear what it can — the assertions below then judge the directory and name whatever
 * survived. Never a glob: see the module header. */
export function sweepFixtures(): void {
  for (const n of GENERATED_NAMES) {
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
// process that had no chance to clear it.
sweepFixtures();
assert(
  generated().length === 0,
  `AC2: the out-of-band sweep at the top of the guard's run leaves the directory holding none of the GENERATED names (left ${JSON.stringify(generated())})`,
);

// ---- 1. The directory really can hold these names. Without this, "the directory holds
// none of them" is satisfiable by a directory that never accepted one.
{
  const p = writeGenerated(GENERATED.tie[0] as string, 10);
  assert(
    existsSync(p),
    `AC2 precondition: the fixtures directory accepts a generated-timing-* file (wrote ${GENERATED.tie[0]})`,
  );
}

// ---- 2. The sweep removes what a leaked process would have left, and only that.
{
  // Planted directly by this process — not through `writeGenerated` — because a leak is
  // a file sitting in the directory and the sweep must not depend on which writer made
  // it. `writeGenerated`'s own sweep would otherwise be the thing cleaning up, and the
  // judgement would be about the harness rather than about the out-of-band route.
  const planted = [
    GENERATED.many[0] as string,
    GENERATED.many[1] as string,
    GENERATED.slow2,
    GENERATED.channelsSlow,
    STRAY,
  ];
  for (const n of planted) {
    writeFileSync(path.join(FIXTURES, n), '#!/usr/bin/env bun\nconsole.log("planted");\n');
  }
  const before = generated();
  assert(
    planted.every((n) => before.includes(n)),
    `AC2: the planted generated names are present before the sweep, so the sweep has something to remove (found ${JSON.stringify(before)})`,
  );

  sweepFixtures();

  const after = generated();
  // POLARITY. `after` is the whole directory of `generated-timing-*` names, and STRAY is
  // deliberately NOT in the sweep's list — so the STRAY being present is the PASS here, and
  // the empty answer below is the one that must be read off the same array. A row that
  // asserted `after.length === 0` would contradict the row after it and be red in the very
  // state the sweep is correct (`lib/assert-rig.ts` prints `✓` for truthy, so a message and
  // a condition that disagree is a green that lies). What "none of the GENERATED names"
  // means is: the directory's contents, minus the one name this file owns.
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
    generated().length === 0,
    `AC2: this file ends with the directory it judges holding no generated-timing-* name at all, the STRAY witness included, so a red row above cannot itself be the leak this ticket is about (left ${JSON.stringify(generated())})`,
  );
}

// ---- 3. The route this sweep is the backstop FOR is named, not claimed closed. AC5
// asks for disclosure; what is asserted is that the route file never claims a killed
// process cleans up for itself — a positive statement that would be false, and the one a
// later rewrite is most likely to add. (Judged against the sibling file, not this one: a
// file cannot quote its own absence.)
{
  const src = readFileSync(path.join(HERE, "test-AC2-fixture-sweep-default-route.ts"), "utf8");
  assert(
    /SIGKILL/.test(src),
    "AC2: the sibling route file names SIGKILL, the route an in-process hook cannot serve",
  );
  assert(
    !/SIGKILL[^\n]*\b(cleans? up|removed|deleted)\b/i.test(src),
    "AC2: nothing in the route file claims a SIGKILLed process cleans up — the route is disclosed as a leak, and this sweep is the backstop for it",
  );
}

// Name the file on the failing path: the smoke pool's digest tail keeps `✗`-containing
// lines (lib/verify-report.sh), so a red run is attributable to this file.
if (exit !== 0) console.log(`✗ ${import.meta.filename.replace(/^.*\//, "")}: see the ✗ rows above`);
process.exit(exit);
