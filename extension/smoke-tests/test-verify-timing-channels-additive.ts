#!/usr/bin/env bun
import { assert, exit } from "./lib/assert-rig.ts";
/**
 * Issue #2449 (epic #2424 item 3) / #2813 — the ceiling cannot disturb the verdict
 * CHANNELS. Split from test-verify-timing-ceiling-channels.ts for #2813: the three arms
 * below are three boots of the loop over one set and were about a third of that file's
 * wall clock, and the case is a seam of its own — it is the only channel case whose
 * claim is a comparison BETWEEN two runs rather than a verdict from one.
 *
 * What is pinned (case 8 of the file it came from):
 *
 *   With the ceiling on and no file over the bound, stdout is BYTE-IDENTICAL to the same
 *   run without the knob, and the opted-out stderr is the opted-in stderr with the timing
 *   lines deleted and nothing else changed. The ceiling is additive for every in-bounds
 *   file, which is the strongest claim available for a new arm: the tally, the `FAILED:`
 *   markers and the 800-char evidence window are all read from stdout.
 *
 * Why the three boots are all here and none can go. The byte-identity claim is about two
 * runs of the SAME set, so the set is fixed and every arm pays its own boot: a run with
 * nothing slow in it would pass on the absence of the ceiling's rows rather than on their
 * being additive, so the slow file is required; the off-path arm is the other half of the
 * stderr comparison; and the ceiling arm is the subject of both. The set's three jobs run
 * CONCURRENTLY (`PI_ENSEMBLE_VERIFY_TEST_JOBS`, pinned per spawn rather than inherited),
 * so the wall clock is one boot plus the LONGEST job's sleep — pool width changes only
 * that wall time, never a job's own `TIME` row, which is what every assertion here reads.
 * Width is not a sleep: a fixture that must sit past the bound still sleeps past it.
 *
 * Why the durations are what they are. The fixture is a 2 s generated timer against the
 * 30 s knob — 1/15th of the bound, so its `TIME` row can never be read as past it — and
 * the fixture's own printed line is a constant, which is what lets two runs of it be
 * compared byte for byte. Durations sit well past any bound they are graded against, far
 * enough that a run several times as slow as measured still lands on the right side of the
 * verdict, and they are timers, not spin loops: the loop's clock is bash `SECONDS`, so wall
 * time is all the record needs and a busy wait charged a core for every second of it while
 * measuring nothing but its own scheduler. Nothing else moves this file's wall clock: the
 * pool's poll tick and the watchdog's poll were each measured against the shipped loop and
 * each changed the run by well under half a second. The cost is the sleeps, which are the
 * assertions. See the sibling file's header for the ±50% swing that sets the margin.
 */
import {
  FAIL,
  GENERATED,
  PASS,
  ceilingLines,
  removeGenerated,
  runLoop,
  stripTiming,
  writeGenerated,
} from "./lib/verify-loop-timing-harness.ts";

// ------------------------- Case 8: the ceiling cannot disturb the verdict channels

{
  // The strongest additive claim available for the new arm, and the mirror of case
  // 5 for the knob: with the ceiling on and off over the SAME set, stdout — the
  // stream the tally, the `FAILED:` markers and the 800-char evidence window are
  // read from — is byte-identical while no file is over the bound, and the opted-
  // out stderr is the opted-in stderr with the timing lines deleted, nothing else.
  //
  // The set carries a slow file that stays IN bounds under the 30 s knob — a 2 s
  // generated timer, 1/15th of the bound, so its `TIME` row can never be read as past
  // it — because a run with nothing slow in it would pass this on the absence of the
  // ceiling's rows rather than on their being additive. The fixture's own printed line
  // is a constant, which is what lets two runs of it be compared byte for byte.
  const A = writeGenerated(GENERATED.additiveSlow, 2000);
  const set = [A, PASS, FAIL];
  // The set's three jobs run CONCURRENTLY (`PI_ENSEMBLE_VERIFY_TEST_JOBS`, pinned per
  // spawn rather than inherited). Pool width changes only the run's WALL time — every
  // job's own `TIME` row keeps the whole-second span of its own start and stop clocks,
  // which is what every assertion in the three arms below reads — so the arms compare
  // the same channels they always did. Width is not a sleep: a fixture that must sit
  // past the bound still sleeps past it.
  const JOBS = { PI_ENSEMBLE_VERIFY_TEST_JOBS: "3" };
  try {
    const base = runLoop(set, JOBS);
    const ceiling = runLoop(set, { ...JOBS, PI_ENSEMBLE_VERIFY_TIMING_CEILING_S: "30" });
    assert(
      base.status === 1 && ceiling.status === 1,
      `case 8: both runs report the fixture's own failure (got ${base.status}/${ceiling.status})`,
    );
    assert(
      base.stdout === ceiling.stdout,
      `case 8: an in-bounds ceiling changes stdout not at all (${base.stdout.length}B vs ${ceiling.stdout.length}B)`,
    );
    assert(
      ceilingLines(ceiling.stderr).length === 0,
      `case 8: no CEILING line for a file under the bound (got ${JSON.stringify(ceilingLines(ceiling.stderr))})`,
    );
    // `PI_ENSEMBLE_VERIFY_TIMING: "0"` is the knob half of the off path and the ceiling
    // knob itself is pinned off by the harness, so this arm takes the loop's own
    // first-return gate — the shape 7f of the sibling file pins as the off path, and the
    // one this comparison must match line for line. At 30 s nothing in the set is over
    // the bound, so the two channels are comparable at all.
    const off = runLoop(set, {
      ...JOBS,
      PI_ENSEMBLE_VERIFY_TIMING_CEILING_S: "30",
      PI_ENSEMBLE_VERIFY_TIMING: "0",
    });
    // The one filter, as 7f uses it (it also drops `CEILING:`, the shape this run can
    // print). Case 5 of test-verify-loop-timing.ts is the sibling claim with no ceiling
    // in play. Two hand-written filters over one channel are two claims that can drift
    // apart; `stripTiming` is the single seam that says which lines belong to the clock.
    assert(
      stripTiming(ceiling.stderr) === off.stderr,
      `case 8: turning the timing off removes the ceiling lines and nothing else (stderr ${JSON.stringify(off.stderr.slice(0, 160))})`,
    );
  } finally {
    removeGenerated(A);
  }
}

process.exit(exit);
