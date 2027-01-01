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
 * THE ARMS' FIXTURE NAMES CARRY A PER-PARENT TOKEN. The pool runs test files in parallel
 * in one shared fixtures directory, and every process that calls `writeGenerated` installs
 * an exit-time sweep over the paths it wrote (`lib/fixture-sweep.ts`). Two arms writing
 * the same well-known `GENERATED` name therefore let a sibling job's sweep — or the
 * out-of-band guard's — reap this run's leak before this file gets to judge it, turning a
 * real leak row into a judgement about an empty directory. The token makes the names this
 * parent's alone, so no other process can name them; the parent still chooses them, so the
 * assertions below name exactly what the child wrote.
 *
 * THE PARENT RECORDS WHETHER IT ACTUALLY SIGNALED. `c.kill()` reports delivery, and
 * every arm captures that before `exit` fires. Without it the SIGKILL row is satisfied by
 * a child nobody ever signalled — a parent killed mid-arm abandons its child, which now
 * ends on its own deadline (see the child's jsdoc), and an abandoned child and a killed
 * one look identical in the directory. So a row that needs a signal asserts the signal
 * landed. The parent also SIGKILLs a child still alive on its own `exit`, which is the
 * best-effort reap for the routes where a hook can still run.
 *
 * Every row states the POSITIVE condition: `lib/assert-rig.ts` prints `✓` for truthy, so
 * a message written as failure text prints `✓ FAIL …` and reads green.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import { GENERATED, HERE } from "./lib/verify-loop-timing-harness.ts";
import { isAc2Sibling, reapStaleAc2 } from "./lib/ac2-fixture-owners.ts";

const FIXTURES = path.join(HERE, "fixtures", "verify-loop");
const CHILD = path.join(HERE, "lib", "sigterm-fixture-child-2719.ts");
/** The out-of-band guard whose sweep is the backstop for the SIGKILL route. */
const GUARD = path.join(HERE, "test-AC2-fixture-sweep-out-of-band.ts");

function generated(): string[] {
  return readdirSync(FIXTURES).filter((f) => f.startsWith("generated-timing-"));
}

/** The `generated-timing-*` entries a SIBLING pool job owns — every name carrying one of
 * the scratch tags this concern's files use, plus the names in the harness' `GENERATED`
 * list. Neither is this file's evidence: the first belongs to a file running at the same
 * moment, and the second is written and swept by the timing tests, which the pool runs
 * concurrently with this one. Both are excluded from the judgements below rather than
 * waited for — a test that blocks a green on what an unrelated job has in flight is a
 * flake, not a gate. A name carrying none of these is an unattributed leftover, and the
 * rows that see one stay red, which is AC2's subject: a leak that no owner's sweep took. */
/** The `generated-timing-*` entries a SIBLING pool job owns — a name carrying one of the
 * scratch tags this concern's files use OTHER THAN THIS FILE'S OWN, or one on the harness'
 * `GENERATED` roster. Neither is this file's evidence: the first belongs to a file running
 * at the same moment, and the second is written and swept by the timing tests, which the
 * pool runs concurrently with this one. Both are set aside rather than waited for — a test
 * that blocks a green on what an unrelated job has in flight is a flake, not a gate.
 *
 * This file's own tag is deliberately NOT part of the filter: the SIGKILL arm's leak
 * carries it, and a route whose evidence is excluded from the judgement is an assertion
 * about nothing. A name carrying no tag at all is an unattributed leftover, and the rows
 * that see one stay red — that is AC2's subject: a leak no owner's sweep took. */
function siblingNames(): string[] {
  const listed = new Set<string>([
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
  ]);
  return generated().filter(
    (f) =>
      listed.has(f) ||
      /-2719ac[13](?:-|\.ts$)/.test(f) ||
      isAc2Sibling(f),
  );
}

/** What this file judges: the directory with every sibling-owned name set aside. */
function own(): string[] {
  return generated().filter((f) => !siblingNames().includes(f));
}

/** The one criterion that is safe to match on when cleaning up: a name this file owns and
 * nothing else writes. Same idiom as the sibling sweeps (`-2719ac2-` tagged, predicate
 * requires the tag), so a concurrent sibling job cannot have its files taken by this loop
 * and cannot take ours. */
const TAG = `${process.pid}-2719ac2`;

/** The names the child writes, asserted against rather than trusted: a route whose
 * fixture never appeared would pass a "cleaned up" assertion on an empty set. Built on
 * the harness' own `many` stem, so the shape is one the loop's name rules and the AC4
 * tracked-fixture guard already judge — a `generated-timing-*` `.ts` that is not `-live` —
 * and the token is what makes them this run's rather than a name a sibling's sweep knows. */
const LEAK_NAMES = [0, 1].map((i) => `generated-timing-many-${TAG}-${i}.ts`);

// A previous killed parent can leave tokenized names behind. Reap only dead owners;
// live siblings and this run's own leak evidence remain visible to the judgments.
reapStaleAc2(FIXTURES);

/** Where the `hooked` arm leaves its SIGTERM witness: this process's own scratch, never a
 * predictable name in a directory another job sweeps. */
const SCRATCH = mkdtempSync(path.join(tmpdir(), `pi-2719-ac2-${process.pid}-`));

type Arm = {
  code: number | null;
  sig: string | null;
  /** Whether the parent's `kill()` reported the signal as delivered. Without it a child
   * that ended on its own deadline is indistinguishable from one this process killed, and
   * the SIGKILL leak row would be satisfied by a child nobody ever signalled. */
  signalled: boolean;
  /** True when `exit` never fired and the arm's own deadline ended it. Such an arm has no
   * verdict at all, so the rows below that need one fail rather than hang until the pool's
   * watchdog kills the file and reports nothing. */
  timedOut: boolean;
  /** The directory's own-name entries at the child's exit — the snapshot every row below
   * judges. Read once, because a second read after a SIGKILL asks what every other process
   * on the machine did to this directory in the intervening milliseconds: that is the
   * pool's scheduling, not the route under test. */
  left: string[];
  /** The arm's two names, observed while the child was still running and had not yet been
   * signalled. Without it an empty `left` is equally a cleanup and an absence, and the
   * distinction is the whole subject of the file. */
  wrote: string[];
};

/** How long the child holds the event loop before the signal lands — long enough for bun
 * to have started it, resolved its imports, written both fixtures and entered the hold, so
 * the signal arrives mid-run rather than during startup. */
const HOLD_MS = 1200;

/** How long to wait for `exit` after the signal before calling the arm dead. Generous
 * against a loaded pool, and far below the file's watchdog, so a child whose `exit` never
 * fires is reported as a failed arm instead of parking the whole file. */
const EXIT_DEADLINE_MS = 10_000;

/** The child this file spawned and has not yet seen exit. Best-effort reaped on the
 * parent's own `exit` below; the child's own deadline is what covers a SIGKILLed parent,
 * which no hook of ours can serve. */
let live: { pid?: number } | null = null;
process.on("exit", () => {
  try {
    live?.pid !== undefined && process.kill(live.pid, "SIGKILL");
  } catch {
    /* already gone — the child's own deadline is the backstop */
  }
});

/** Spawn the child in `mode`, signal it after `HOLD_MS`, and report how it ended, what the
 * directory held at its exit, and what it held while it ran. The assertions below judge
 * what the runtime actually did, not what was asked for — which is why `sig`/`code` and
 * `signalled` are reported, so a runtime that ignored the signal, or a parent that never
 * delivered it, is named rather than excused. */
function signalArm(mode: string, signal: NodeJS.Signals, mark?: string): Promise<Arm> {
  return new Promise<Arm>((resolve) => {
    const c = spawn("bun", [CHILD, mode, mark ?? "", LEAK_NAMES.join(",")], { cwd: HERE });
    live = c;
    let wrote: string[] = [];
    let signalled = false;
    // Poll while the child lives, recording the widest set of its names ever seen. A child
    // that wrote nothing is caught here, not by the exit snapshot.
    const witness = setInterval(() => {
      const seen = own().filter((f) => LEAK_NAMES.includes(f));
      if (seen.length > wrote.length) wrote = seen;
    }, 25);
    const settle = (arm: Arm): void => {
      clearTimeout(t);
      clearTimeout(deadline);
      clearInterval(witness);
      live = null;
      resolve(arm);
    };
    const t = setTimeout(() => {
      signalled = c.kill(signal);
    }, HOLD_MS);
    // An arm that never sees `exit` has no verdict, and a file that waits for one reports
    // nothing at all — the same failure as silence, and worse, because it costs the pool
    // its whole watchdog. Fail the arm and let the rows below red.
    const deadline = setTimeout(() => {
      settle({ code: null, sig: null, signalled, timedOut: true, left: own(), wrote });
    }, EXIT_DEADLINE_MS);
    c.on("exit", (code, sig) => {
      settle({ code, sig: sig ?? null, signalled, timedOut: false, left: own(), wrote });
    });
  });
}

// ---- 1. SIGKILL: the route no hook can serve. Disclosed as a leak, not fixed.
{
  const r = await signalArm("plain", "SIGKILL");
  assert(
    !r.timedOut,
    `AC2 SIGKILL: the arm reached a verdict — the child's exit event fired within ${EXIT_DEADLINE_MS}ms, so the rows below judge a real process rather than a hang (${JSON.stringify(r)})`,
  );
  assert(
    r.signalled,
    `AC2 SIGKILL: this parent delivered the SIGKILL to the child before it ended, so the leak row below is about a process this file killed and not one that abandoned its parent (kill reported ${String(r.signalled)})`,
  );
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
  const before = own();
  assert(
    LEAK_NAMES.every((n) => before.includes(n)),
    `AC2 precondition: the killed child left its fixtures in the directory, so the judgement below has something to judge (found ${JSON.stringify(before)})`,
  );
  assert(
    existsSync(GUARD),
    `AC2: the out-of-band guard exists as a runnable file (${GUARD}) — without it nothing in this repository sweeps the fixtures directory from another process`,
  );
  // `bun run <guard>` with the leaked names as its argument — exactly how the shipped
  // loop runs a test file (`lib/verify-kill.sh`), plus the names this arm left, which the
  // guard's own `GENERATED` list cannot name because they carry this process's token. So
  // the guard is asked to clear the leak it is the backstop FOR, and the rows below judge
  // the DIRECTORY rather than the call: the harness' `removeGenerated` swallows its own
  // failure, so "the guard ran" proves nothing (AC3's point, and the reason this file
  // does not simply call a cleanup verb).
  const g = spawnSync("bun", ["run", path.basename(GUARD), LEAK_NAMES.join(",")], {
    cwd: HERE,
    encoding: "utf8",
    timeout: 300_000,
  });
  assert(
    g.status === 0,
    `AC2: the guard test passes on its own run, asked to clear this arm's leaked names (status ${g.status}; stderr ${JSON.stringify((g.stderr || "").slice(0, 200))})`,
  );
  const left = own();
  assert(
    left.length === 0,
    `AC2: after the guard test's own run the directory holds none of the GENERATED names a SIGKILL left behind (left ${JSON.stringify(left)})`,
  );
}

// ---- 3. SIGTERM with the shipped handler: an in-process hook DOES serve this one. The
// handler is the shipped one (the child imports `lib/fixture-sweep.ts`), so what is
// judged is the sweep's own SIGTERM route and not a test-local imitation of it.
//
// Three rows, because the directory alone cannot prove this route. The mark file is what
// the SHIPPED handler writes from inside the child: without it, "ended 143 and the
// directory is empty" is equally true of a child whose handler never ran and whose files a
// THIRD party's exit sweep happened to take — the pool's own siblings sweep this same
// directory, so an empty result has more than one cause and only the mark separates them.
// `wrote` is the pair to it: the names had to be there for their absence to be a cleanup
// rather than an absence, which is the same precondition the SIGKILL arm above asserts.
{
  const mark = path.join(SCRATCH, "hooked-mark");
  writeFileSync(mark, "stale"); // the child overwrites it; a leftover from an earlier run is not a witness
  const r = await signalArm("hooked", "SIGTERM", mark);
  assert(
    !r.timedOut && r.signalled,
    `AC2 SIGTERM: this parent delivered the SIGTERM and saw the child exit within ${EXIT_DEADLINE_MS}ms, so the route judged below is the signalled one (signalled ${String(r.signalled)}, timedOut ${String(r.timedOut)})`,
  );
  assert(
    r.code === 143 || r.sig === "SIGTERM",
    `AC2 SIGTERM: the child ended on the signal rather than on its timer (code ${String(r.code)}, signal ${String(r.sig)})`,
  );
  assert(
    existsSync(mark) && readFileSync(mark, "utf8") === "hooked\n",
    `AC2 SIGTERM: the shipped handler ran IN THE CHILD — it wrote its own mark at ${mark} from the SIGTERM route, which is what separates this row from a directory an unrelated job's sweep emptied (mark present: ${String(existsSync(mark))})`,
  );
  rmSync(mark, { force: true });
  assert(
    r.wrote.length === LEAK_NAMES.length,
    `AC2 SIGTERM precondition: the hooked child's two generated names were in the directory while it ran, so the cleanup row below judges files that were there (found ${JSON.stringify(r.wrote)})`,
  );
  assert(
    r.left.length === 0,
    `AC2 SIGTERM: the shipped SIGTERM hook swept the fixtures the same child wrote, which is the distinction between this route and the SIGKILL arm above (left ${JSON.stringify(r.left)})`,
  );
}

// ---- 4. No scratch from this file survives, so the tree it judges is the tree the
// gate sees. The guard's own sweep is what takes the harness-owned names; this loop takes
// any `generated-timing-*` still here that carries this file's tag, which after the
// assertions above is exactly what the killed arm left. A name without the tag belongs to
// a sibling job running in the pool and is outside the match.
for (const n of generated()) {
  if (!n.includes(TAG)) continue;
  try {
    unlinkSync(path.join(FIXTURES, n));
  } catch {
    /* left for the next guard run's out-of-band sweep, which is AC2's own subject */
  }
}
rmSync(SCRATCH, { recursive: true, force: true });
reapStaleAc2(FIXTURES);
assert(
  own().length === 0,
  `AC2: this file returns with the fixtures directory free of every generated-timing-* name other than a sibling job's own (left ${JSON.stringify(own())})`,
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
