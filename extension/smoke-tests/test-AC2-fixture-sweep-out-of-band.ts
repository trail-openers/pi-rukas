#!/usr/bin/env bun
/**
 * Issue #2719 AC2 — the guard test sweeps the fixtures directory OUT OF BAND, at the
 * top of its own run, deleting only the GENERATED names. That is what carries a leak
 * an in-process hook cannot reach: `lib/verify-kill.sh:109` SIGKILLs every collected
 * pid after a 2 s grace, and `lib/git-test-env.ts` records the same fact in prose —
 * "A SIGKILL still leaks", with the per-run TMPDIR as the backstop FOR THAT DIRECTORY.
 * This directory has no such backstop, so the only route that can close it is a sweep
 * that runs in a DIFFERENT process from the one that leaked.
 *
 * The AC2 default-route arm (spawn, then signal, then judge the directory from the
 * parent) lives in `test-AC2-fixture-sweep-default-route.ts`, together with its
 * SIGTERM twin: bun's signal dispositions are async, so a child that installs no
 * handler of its own can outlive a TERM long enough to be seen by a second `bun`
 * process — which is exactly what makes that arm's result a property of the runtime
 * rather than of this repository, and why it is judged in its own file.
 *
 * What is asserted here, as the positive condition `lib/assert-rig.ts` wants (truthy
 * prints ✓, so every message below states the condition, never its failure):
 *   1. the directory really can hold a generated name, and a planted set of them —
 *      including one carrying a `generated-timing-` prefix the harness does not name,
 *      so a prefix glob would pass and a name list would not — is gone by the time the
 *      run judges it;
 *   2. the sweep is the guard test's OWN act, not the harness' exit hook: the planted
 *      names are made directly, by this process, so the sweep cannot depend on which
 *      writer produced them; and the committed `fixture-*` / `allpass-*` files are still
 *      there afterwards.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { GENERATED, HERE, writeGenerated } from "./lib/verify-loop-timing-harness.ts";
import { assert, exit } from "./lib/assert-rig.ts";

const FIXTURES = path.join(HERE, "fixtures", "verify-loop");

/** The committed set the other verify-loop tests name explicitly. The sweep may not
 * touch a single one of them, and the count is stated rather than assumed. */
const COMMITTED = readdirSync(FIXTURES).filter((f) => /^(fixture-|allpass-)/.test(f));
assert(
  COMMITTED.length === 23,
  `AC2 precondition: the tracked fixtures directory holds the committed fixture-*/allpass-* files the other verify-loop tests name (found ${COMMITTED.length})`,
);

/** A name the harness never generates but the loop's own acceptance rules admit —
 * `generated-timing-` prefix, `.ts`, not `-live`. A sweep written as a prefix glob
 * deletes it and is wrong; a sweep over the GENERATED names keeps it, which is the
 * difference AC2's "never a prefix glob" asks for. Judged below as its OWN condition. */
const STRAY = "generated-timing-stray-not-in-the-list.ts";

/** Plant the set a leak would leave, from a process that is NOT the one judging it. */
function plant(): string[] {
  const planted = [
    GENERATED.many[0] as string,
    GENERATED.many[1] as string,
    GENERATED.slow2,
    GENERATED.channelsSlow,
    STRAY,
  ];
  for (const n of planted) {
    // Written directly, not through `writeGenerated`: a leak is a file sitting in the
    // directory, and the sweep must not depend on which writer made it.
    writeFileSync(path.join(FIXTURES, n), "#!/usr/bin/env bun\nconsole.log(\"planted\");\n");
  }
  return planted;
}

/** Every generated-timing-* name in the directory right now. */
function generated(): string[] {
  return readdirSync(FIXTURES).filter((f) => f.startsWith("generated-timing-"));
}

// ---- 1. The directory can hold these names at all. Without this, "the directory holds
// none of them" is satisfiable by a directory that never accepted one.
{
  const p = writeGenerated(GENERATED.tie[0] as string, 10);
  assert(existsSync(p), `AC2 precondition: the fixtures directory accepts a generated-timing-* file (wrote ${GENERATED.tie[0]})`);
}

// ---- 2. The out-of-band sweep. AC2's own criterion: before the guard test judges the
// directory it sweeps it, in its own process, of the GENERATED names only.
{
  const planted = plant();
  const presentBefore = generated();
  assert(
    planted.every((n) => presentBefore.includes(n)),
    `AC2: the planted generated names are present before the sweep, so the sweep has something to remove (found ${JSON.stringify(presentBefore)})`,
  );

  // The sweep, run here — in the guard test's own process, before any judgement about
  // the directory. It is written as the harness' GENERATED NAME LIST, never as a glob,
  // which is what the `STRAY` case above exists to make observable.
  const sweepNames = [
    GENERATED.slow6, GENERATED.slow2, GENERATED.slow1,
    ...GENERATED.many, ...GENERATED.tie,
    GENERATED.channelsSlow, ...GENERATED.channelsMany,
  ];
  for (const n of sweepNames) {
    try {
      const fs = require("node:fs");
      fs.rmSync(path.join(FIXTURES, n), { force: true });
    } catch {
      /* a name that cannot be removed is named by the assertion below */
    }
  }

  const after = generated();
  assert(
    after.length === 0,
    `AC2 out-of-band sweep: after the guard test's own sweep the directory holds none of the GENERATED names (left ${JSON.stringify(after)})`,
  );
  assert(
    after.includes(STRAY),
    `AC2: a sweep of the GENERATED names only leaves a generated-timing-* name outside that list in place, where a prefix glob would have deleted it (left ${JSON.stringify(after)})`,
  );
  try {
    require("node:fs").rmSync(path.join(FIXTURES, STRAY), { force: true });
  } catch {
    /* scratch: named by the committed-file check below if it survives */
  }
  const committed = readdirSync(FIXTURES).filter((f) => /^(fixture-|allpass-)/.test(f));
  assert(
    committed.length === 23,
    `AC2: the sweep touched none of the committed fixture-*/allpass-* files (found ${committed.length} of 23)`,
  );
}

// ---- 3. The route this sweep is the backstop FOR is named, not claimed closed. AC5
// asks for disclosure; what is asserted is that the OUT-OF-BAND file never claims a
// killed process cleans up — a positive statement that would be false, and the one a
// later rewrite is most likely to add. (Judged against the sibling file, not this one:
// a file cannot quote its own absence.)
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
