#!/usr/bin/env bun
/**
 * Issue #2719 AC2, second half — the routes an in-process hook CANNOT reach, judged
 * from outside the process that leaked. `lib/verify-kill.sh` SIGKILLs every collected
 * pid unconditionally after a 2 s grace, and `lib/git-test-env.ts` states the
 * consequence for its own directory: "A SIGKILL still leaks; the gate's per-run TMPDIR
 * (lib/verify-loop.sh) is the backstop for that." The fixtures directory has no such
 * backstop, so the only thing that can close it is a sweep in a different process —
 * `test-AC2-fixture-sweep-out-of-band.ts`, which this file drives as a real child.
 *
 * The order is the whole point:
 *   1. leak on purpose, by a route no `exit`/`SIGINT`/`SIGTERM` hook can serve, and
 *      prove the leak happened (the SIGKILL result is asserted as a LEAK, deliberately —
 *      AC5 asks that this route be disclosed rather than claimed closed, and a test that
 *      asserted a killed process cleans up would be asserting the impossible);
 *   2. then run the shipped out-of-band guard and assert the directory is clean — the
 *      sweep being the backstop a killed process could not be.
 *
 * `spawn`, not `spawnSync`, for the signalled arms: `spawnSync` hands the child the
 * parent's signal dispositions and cannot be signalled mid-run from the parent, so the
 * route under test would not be the route the parent observes.
 *
 * Every row states the POSITIVE condition: `lib/assert-rig.ts` prints `✓` for truthy, so
 * a message written as failure text prints `✓ FAIL …` and reads green.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, unlinkSync } from "node:fs";
import * as path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import { GENERATED, HERE } from "./lib/verify-loop-timing-harness.ts";

const FIXTURES = path.join(HERE, "fixtures", "verify-loop");
const CHILD = path.join(HERE, "lib", "sigterm-fixture-child-2719.ts");
/** The out-of-band guard whose sweep is the backstop for the SIGKILL route. */
const GUARD = path.join(HERE, "test-AC2-fixture-sweep-out-of-band.ts");

function generated(): string[] {
  return readdirSync(FIXTURES).filter((f) => f.startsWith("generated-timing-"));
}

/** The names the child writes, asserted against rather than trusted: a route whose
 * fixture never appeared would pass a "cleaned up" assertion on an empty set. */
const LEAK_NAMES = [GENERATED.many[0] as string, GENERATED.many[1] as string];

type Arm = { code: number | null; sig: string | null; left: string[] };

/** Spawn the child in `mode`, signal it after `delayMs`, and report how it ended plus
 * what the directory holds. The kill is deliberately racy (a 1.2 s hold) and the
 * assertions below judge what the runtime actually did, not what was asked for — which
 * is recorded in `sig`/`code` so a runtime that ignored the signal would be named. */
function signalArm(mode: string, signal: NodeJS.Signals): Promise<Arm> {
  return new Promise<Arm>((resolve) => {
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
  const r = await signalArm("plain", "SIGKILL");
  assert(
    r.sig === "SIGKILL",
    `AC2 SIGKILL: the child was killed rather than exiting on its own (code ${String(r.code)}, signal ${String(r.sig)})`,
  );
  assert(
    LEAK_NAMES.every((n) => r.left.includes(n)),
    `AC2 SIGKILL: the route leaks, as disclosed — a SIGKILLed process leaves its generated fixtures in the tracked directory for the out-of-band sweep to find (left ${JSON.stringify(r.left)}, expected ${JSON.stringify(LEAK_NAMES)})`,
  );
}

// ---- 2. The out-of-band sweep, run as the separate process it is. `bun run <guard>` —
// exactly how the shipped loop runs a test file (`lib/verify-kill.sh`), so this judges
// the guard the way the gate does. Asking the DIRECTORY afterwards is the only evidence:
// the harness' `removeGenerated` swallows its own failure, so "the guard ran" proves
// nothing (AC3's point, and the reason this file does not simply call a cleanup verb).
{
  const before = generated();
  assert(
    LEAK_NAMES.every((n) => before.includes(n)),
    `AC2 precondition: the killed child left its fixtures in the directory, so the judgement below has something to judge (found ${JSON.stringify(before)})`,
  );
  assert(
    existsSync(GUARD),
    `AC2: the out-of-band guard exists as a runnable file (${GUARD}) — without it nothing in this repository sweeps the fixtures directory from another process`,
  );
  const g = spawnSync("bun", ["run", path.basename(GUARD)], {
    cwd: HERE,
    encoding: "utf8",
    timeout: 300_000,
  });
  assert(
    g.status === 0,
    `AC2: the guard test passes on its own run (status ${g.status}; stderr ${JSON.stringify((g.stderr || "").slice(0, 200))})`,
  );
  const left = generated();
  assert(
    left.length === 0,
    `AC2: after the guard test's own run the directory holds none of the GENERATED names a SIGKILL left behind (left ${JSON.stringify(left)})`,
  );
}

// ---- 3. SIGTERM with the shipped handler: an in-process hook DOES serve this one. The
// handler is the shipped one (the child imports `lib/fixture-sweep.ts`), so what is
// judged is the sweep's own SIGTERM route and not a test-local imitation of it.
{
  const r = await signalArm("hooked", "SIGTERM");
  assert(
    r.code === 143 || r.sig === "SIGTERM",
    `AC2 SIGTERM: the child ended on the signal rather than on its timer (code ${String(r.code)}, signal ${String(r.sig)})`,
  );
  const left = generated();
  assert(
    left.length === 0,
    `AC2 SIGTERM: the shipped SIGTERM hook swept the fixtures the same child wrote, which is the distinction between this route and the SIGKILL arm above (left ${JSON.stringify(left)})`,
  );
}

// ---- 4. No scratch from this file survives, so the tree it judges is the tree the
// gate sees. The guard's own sweep is what takes the harness-owned names; this loop takes
// any `generated-timing-*` still here at the end of this run, which after the assertions
// above can only be this file's own leftovers.
for (const n of generated()) {
  try {
    unlinkSync(path.join(FIXTURES, n));
  } catch {
    /* left for the next guard run's out-of-band sweep, which is AC2's own subject */
  }
}
assert(
  generated().length === 0,
  `AC2: this file returns with the fixtures directory free of every generated-timing-* name (left ${JSON.stringify(generated())})`,
);

// ---- 5. The committed files survived the whole exercise.
{
  const committed = readdirSync(FIXTURES).filter((f) => /^(fixture-|allpass-)/.test(f));
  assert(
    committed.length === 23,
    `AC2: no committed fixture-*/allpass-* file was lost across the kill arms and the sweep (found ${committed.length} of 23)`,
  );
}

// Name the file on the failing path: the smoke pool's digest tail keeps `✗`-containing
// lines (lib/verify-report.sh), so a red run is attributable to this file.
if (exit !== 0) console.log(`✗ ${import.meta.filename.replace(/^.*\//, "")}: see the ✗ rows above`);
process.exit(exit);
