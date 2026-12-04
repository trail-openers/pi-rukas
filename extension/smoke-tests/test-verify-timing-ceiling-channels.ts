#!/usr/bin/env bun
/**
 * Issue #2449 (epic #2424 item 3) — R5's other half: the ceiling's offenders reach the
 * driver through the OUT-OF-BAND report file, not through stdout.
 *
 * This file is what remains of the original ceiling-channels split. The AGENTS.md §12
 * 500-line cap took the verdict-channel cases (7a–7g) and the knob parse to
 * test-verify-timing-ceiling.ts, and #2813 moved each of the remaining case groups to a
 * file of its own, because a per-file ceiling is judged per FILE and the CI shards run
 * files in parallel: one file carrying all four groups paid four boots of the loop in
 * series and read over the bound alone, while four files of one group each pay one boot
 * apiece and every shard sees a smaller row. The seams are:
 *
 *   * test-verify-timing-ceiling-half.ts — case 13, the copied-lib ceiling half (#2813).
 *   * test-verify-timing-channels-additive.ts — case 8, the byte-identity between two
 *     runs. Kept whole in one file because the claim IS two runs of the SAME set: a boot
 *     that moved elsewhere would compare a run against a set it never ran.
 *   * test-verify-timing-channels-readcount.ts — case 10, AC1's read-once count.
 *   * test-verify-timing-channels-listwarn.ts — case 11, AC2's unreadable-list warning.
 *   * test-verify-timing-listed.ts — case 12, the allow-list matcher, the one channel
 *     case that never starts the loop.
 *
 * What is pinned here (case 9 of the original file):
 *
 *   R5 says an offender is a NAMED failure, and the driver does not read stdout: it reads
 *   the report file the loop writes when `VERIFY_REPORT_FILE` names a path the driver
 *   pre-created (#1404), whose `FAILED-TESTS:` count is built from the same `names` array
 *   the stdout summary is. test-verify-loop.ts pins that channel for REAL failures only,
 *   so nothing pinned it for a ceiling offender: a change that stopped joining offenders
 *   to `names` would keep the stdout summary green and hand the driver `FAILED-TESTS: 0`
 *   on an exit-1 run — the exact shape the driver treats as unattributable. Both halves
 *   are asserted on a run whose tests all PASSED, so the only failure in the report is the
 *   clock.
 *
 * Why this file costs what it does, and where the floor is. The one arm needs a run, a
 * run's cost is the loop's ~1 s boot plus the LONGEST job's own sleep (the record is a
 * whole-second clock), and no sleep in here can drop: a fixture that must sit PAST the
 * bound has to clear it by a whole second, so 2 s against 1 s is already the cheapest
 * pair. The offender is the COMMITTED `fixture-ceiling-over.ts` rather than a generated
 * file, so this file writes no fixture at all and the boot is the only cost beyond the
 * sleep. Nothing else moves the wall clock: pool width, the pool's 0.1 s poll tick, and the
 * watchdog's poll were each measured against the shipped loop and each changed the run by
 * well under half a second. The cost is the sleep, which is the assertion. The durations
 * sit well past the bound — far enough that a run several times as slow as measured still
 * lands on the right side of the verdict — and they are timers, not spin loops: the loop's
 * clock is bash `SECONDS`, so wall time is all the record needs and a busy wait charged a
 * core for every second of it while measuring nothing but its own scheduler. See the
 * ceiling test's own header for the ±50% swing that sets the margin.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  CEILING_OVER,
  PASS,
  REPO,
  mkdtempDirSync,
  runLoop,
} from "./lib/verify-loop-timing-harness.ts";
import { assert, exit } from "./lib/assert-rig.ts";

// ------------------------- Case 9: R5's other half — the out-of-band report file

{
  // The path is ABSOLUTE, which also pins R4's key normalisation on this channel:
  // the loop records the caller's spelling verbatim, so the report carries an
  // absolute path while the offender reaches `names` only after `timing_key` has
  // reduced it to the list's key. A matcher that compared the raw string would
  // exempt nothing here and this assertion would go red.
  const dir = mkdtempDirSync(path.join(tmpdir(), "pi-2449-report-"));
  const report = path.join(dir, "report.txt");
  // The writer refuses anything but a regular file the caller created (a symlink
  // would make it an arbitrary-file writer), so the case pre-creates the path — the
  // state the driver's `O_EXCL` creates before it spawns the loop. The loop's report
  // gate is read straight from the environment, ahead of the timing knob's own gate,
  // so this run needs neither the ceiling knob nor `PI_ENSEMBLE_VERIFY_TIMING`: the
  // offender's exit-1 is what makes the report exist at all.
  writeFileSync(report, "");
  const ceiling = runLoop([PASS, path.resolve(REPO, CEILING_OVER)], {
    PI_ENSEMBLE_VERIFY_TIMING_CEILING_S: "1",
    FIXTURE_CEILING_MS: "2000",
    VERIFY_REPORT_FILE: report,
  });
  let body = "";
  try {
    body = existsSync(report) ? readFileSync(report, "utf8") : "";
  } catch {
    // Unreadable is the same answer as absent for these assertions: the driver
    // treats an unreadable report as unattributable, so the case must fail here.
    body = "";
  }
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* a leftover scratch dir is reaped with TMPDIR */
  }
  assert(ceiling.status === 1, `case 9: the ceiling-only run exits 1 (got ${ceiling.status})`);
  assert(
    body.endsWith("FAILED-TESTS: 1\n") && body.includes(path.basename(CEILING_OVER)),
    `case 9: the out-of-band report names the offender and counts it — FAILED-TESTS: 1 (R5; got: ${JSON.stringify(body)})`,
  );
  assert(
    !body.includes(path.basename(PASS)),
    `case 9: the passing file is NOT in the report — only the clock failed (got: ${JSON.stringify(body)})`,
  );
}

process.exit(exit);
