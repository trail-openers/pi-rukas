#!/usr/bin/env bun
/**
 * Issue #2719 AC2, second half — the routes an in-process hook cannot reach, judged
 * from OUTSIDE the process that leaked. `lib/verify-kill.sh:109` SIGKILLs every
 * collected pid unconditionally after a 2 s grace, and `lib/git-test-env.ts` states the
 * consequence for its own directory: "A SIGKILL still leaks; the gate's per-run TMPDIR
 * (lib/verify-loop.sh) is the backstop for that." The fixtures directory has no such
 * backstop, so the only thing that can close it is a sweep in a different process.
 *
 * This file therefore does two things, and the order is the whole point:
 *   1. it leaks on purpose, by a route no `exit`/`SIGINT`/`SIGTERM` hook can serve, and
 *      proves the leak happened; and
 *   2. it then sweeps, as a LATER process would, and asserts the directory is clean —
 *      the out-of-band sweep being what a killed process could not do for itself.
 *
 * The SIGKILL result is asserted as a LEAK, deliberately. AC5 asks that this route be
 * disclosed rather than claimed closed: a test asserting a killed process cleans up
 * would be asserting the impossible, and the honest red here is the one that says a
 * SIGKILL leaves the file behind.
 *
 * The child is a real file under lib/ rather than an inline script: bun gives an ES
 * module no `require`, and its signal dispositions are async, so a child that installs
 * no handler can outlive a TERM — see the two arms below, which record what the runtime
 * actually did rather than what the test expected.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import * as path from "node:path";
import { GENERATED, HERE } from "./lib/verify-loop-timing-harness.ts";
import { assert, exit } from "./lib/assert-rig.ts";

const FIXTURES = path.join(HERE, "fixtures", "verify-loop");
const CHILD = path.join(HERE, "lib", "sigterm-fixture-child-2719.ts");

function generated(): string[] {
  return readdirSync(FIXTURES).filter((f) => f.startsWith("generated-timing-"));
}

/** The names the child writes for the `many` case, asserted against rather than trusted:
 * a route whose fixture never appeared would pass a "cleaned up" assertion vacuously. */
const LEAK_NAMES = [GENERATED.many[0] as string, GENERATED.many[1] as string];

/** Signal a spawned child after `delayMs`, and report how it ended plus what it left. */
function signalArm(mode: "sigterm" | "default", signal: NodeJS.Signals): Promise<{ code: number | null; sig: string | null; left: string[] }> {
  return new Promise((resolve) => {
    const c = spawn("bun", [CHILD, mode], { cwd: HERE });
    const t = setTimeout(() => c.kill(signal), 1200);
    c.on("exit", (code, sig) => {
      clearTimeout(t);
      resolve({ code, sig: sig ?? null, left: generated() });
    });
  });
}

// ---- 1. SIGKILL: the route no hook can serve. Disclosed as a leak, not fixed.
{
  const r = await signalArm("sigterm", "SIGKILL");
  assert(
    r.sig === "SIGKILL",
    `AC2 SIGKILL: the child was killed rather than exiting on its own (code ${String(r.code)}, signal ${String(r.sig)})`,
  );
  assert(
    LEAK_NAMES.every((n) => r.left.includes(n)),
    `AC2 SIGKILL: the route leaks, as disclosed — a SIGKILLed process leaves its generated fixtures in the tracked directory for the out-of-band sweep to find (left ${JSON.stringify(r.left)}, expected ${JSON.stringify(LEAK_NAMES)})`,
  );
}

// ---- 2. The out-of-band sweep is JUDGED as the guard test's own act, not performed
// here. This process plants the leak through the SIGKILL arm above and then asks whether
// the shipped guard — `test-verify-timing-fixture-sweep.ts`, the file the change adds —
// clears it when it runs. Asking the directory is the only evidence available: the
// harness' `removeGenerated` is `rmSync(p,{force:true})` in a `try/catch` that swallows
// its own failure, so "the guard ran" is not evidence at all (that is AC3's point, and
// the reason this file does not simply call the cleanup verb and trust it).
//
// Today this is RED because no such guard is registered in `tsconfig.smoke-tests.json`
// and no such file exists: nothing in the repository sweeps this directory out of band,
// so a SIGKILL's leftovers sit in a tracked directory indefinitely. That is the
// abandonment route #2719 is about, and the reason #2710 did not close it.
{
  const before = generated();
  assert(
    LEAK_NAMES.every((n) => before.includes(n)),
    `AC2 precondition: the killed child left its fixtures in the directory, so the judgement below has something to judge (found ${JSON.stringify(before)})`,
  );

  const GUARD = path.join(HERE, "test-verify-timing-fixture-sweep.ts");
  assert(
    existsSync(GUARD),
    `AC2: the out-of-band guard test exists as a runnable file (${GUARD}) — without it nothing in this repository sweeps the fixtures directory from another process`,
  );
  if (existsSync(GUARD)) {
    const g = spawnSync("bun", [GUARD], { cwd: HERE, encoding: "utf8", timeout: 300_000 });
    assert(
      g.status === 0,
      `AC2: the guard test passes on its own run (status ${g.status}; stderr ${JSON.stringify((g.stderr || "").slice(0, 200))})`,
    );
  }
  assert(
    generated().length === 0,
    `AC2: after the guard test's own run, the directory holds none of the GENERATED names a SIGKILL left behind (left ${JSON.stringify(generated())})`,
  );
}

// ---- 3. SIGTERM with the harness-style handler: an in-process hook DOES serve this
// one, which is the distinction AC1's route list and AC5's disclosure both rest on.
{
  const r = await signalArm("sigterm", "SIGTERM");
  assert(
    r.code === 143 || r.sig === "SIGTERM",
    `AC2 SIGTERM: the child ended on the signal rather than on its timer (code ${String(r.code)}, signal ${String(r.sig)})`,
  );
}

// ---- 4. The committed files survived the whole exercise.
{
  const committed = readdirSync(FIXTURES).filter((f) => /^(fixture-|allpass-)/.test(f));
  assert(committed.length === 23, `AC2: no committed fixture-*/allpass-* file was lost across the kill arms and the sweep (found ${committed.length} of 23)`);
}

// Name the file on the failing path: the smoke pool's digest tail keeps `✗`-containing
// lines (lib/verify-report.sh), so a red run is attributable to this file.
if (exit !== 0) console.log(`✗ ${import.meta.filename.replace(/^.*\//, "")}: see the ✗ rows above`);
process.exit(exit);
