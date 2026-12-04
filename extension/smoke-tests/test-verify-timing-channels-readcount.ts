#!/usr/bin/env bun
/**
 * Issue #2449 (epic #2424 item 3) / #2465 / #2813 — AC1's cost half: the allow-list is
 * read ONCE per run, whatever the number of over-bound rows. Split from
 * test-verify-timing-ceiling-channels.ts for #2813: one armed boot over a three-file
 * set, and the case is a seam of its own — it is the only channel case whose claim is a
 * COUNT taken from outside the process rather than a verdict read off a channel.
 *
 * What is pinned (case 10 of the file it came from):
 *
 *   "Read at most once per run, whatever the number of over-bound rows" is a count, and
 *   a count is measured, not argued. `TIMING_ALLOWLIST_PROBE` names a file that gets
 *   exactly one line per read of the list — one line per `awk` fork — so N over-bound
 *   rows against a 1 s ceiling must still leave the file holding ONE line. This is the
 *   assertion the cache exists to satisfy: the shape that preceded it forked `awk` twice
 *   for every row past the bound, so a ten-row run read the list ten times.
 *
 * Why three files and one boot. The count is only interesting when a run has more than
 * one offender — a single row reads one line under a cache and under a per-row fork
 * alike, which is the vacuous green this suite treats as the worst answer — so the set
 * carries three over-bound files and the arm pays ONE boot, not three. The files run
 * CONCURRENTLY (`PI_ENSEMBLE_VERIFY_TEST_JOBS`, pinned per spawn rather than inherited):
 * width changes only the run's WALL time, never a job's own `TIME` row, and the probe
 * count is not a `TIME` row. Width is not a sleep.
 *
 * Why the durations are what they are. 1 s ceiling against 2 s fixtures, never a
 * sub-second fixture: the row the count depends on is a whole-second floor, so the input
 * has to sit at least a clear second past the bound — 2 s against 1 s is the smallest
 * pair for which `TIME 1` cannot be the honest reading of a 2 s wait. The assertion is a
 * COUNT of list reads over N over-bound rows and does not care how far past the bound a
 * row sits, so the cheap side of the pair is the ceiling, not the fixture, and three rows
 * cost two seconds instead of eight. They are timers, not spin loops: the loop's clock is
 * bash `SECONDS`, so wall time is all the record needs and a busy wait charged a core for
 * every second of it while measuring nothing but its own scheduler. See the sibling
 * file's header for the ±50% swing that sets the margin.
 */
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  GENERATED,
  ceilingLines,
  mkdtempDirSync,
  removeAllowlist,
  removeGenerated,
  runLoop,
  writeAllowlist,
  writeGenerated,
} from "./lib/verify-loop-timing-harness.ts";
import { assert, exit } from "./lib/assert-rig.ts";

// ------------------------- Case 10: AC1's cost half — the list is read ONCE per run

{
  // Three slow files, so the run has three offenders. The probe is handed to the loop
  // and read back by the case; nothing else writes it. The list names NO file, so every
  // row reaches it (an exempt row never asks the list a question and must not be
  // counted — see the probe's placement inside the loader).
  // Generated slow files, not the committed fixture: an exemption is keyed on a PATH,
  // and this run must exempt nothing so every row asks the list its question. Names from
  // `GENERATED.readMany`, which no other test file writes.
  const rows = GENERATED.readMany.map((n) => writeGenerated(n, 2000));
  const probeDir = mkdtempDirSync(path.join(tmpdir(), "pi-2465-readcount-"));
  const probe = path.join(probeDir, "probe.log");
  const list = writeAllowlist([]);
  try {
    const r = runLoop(rows, {
      PI_ENSEMBLE_VERIFY_TIMING_CEILING_S: "1",
      FIXTURE_CEILING_MS: "2000",
      PI_ENSEMBLE_VERIFY_TEST_JOBS: "3",
      TIMING_ALLOWLIST: list,
      TIMING_ALLOWLIST_PROBE: probe,
    });
    const offenders = ceilingLines(r.stderr);
    // The run must actually have been over the bound three times: a run with no
    // offenders would prove the count vacuously, which is the failure mode this whole
    // suite treats as the worst answer.
    assert(
      offenders.length === 3 && r.status === 1,
      `case 10: three files sat over the ceiling and failed the run (${JSON.stringify(offenders)}, status ${r.status})`,
    );
    let reads = 0;
    try {
      reads = readFileSync(probe, "utf8")
        .split("\n")
        .filter((l) => l !== "").length;
    } catch {
      reads = -1;
    }
    assert(
      reads === 1,
      `case 10: AC1 — with the ceiling armed and ${offenders.length} over-bound rows, the allow-list was read ${reads} time(s); exactly ONE read per run is the claim the cache exists to hold (probe ${JSON.stringify(probe)})`,
    );
  } finally {
    removeAllowlist(list);
    for (const p of rows) removeGenerated(p);
    try {
      rmSync(probeDir, { recursive: true, force: true });
    } catch {
      /* a leftover scratch dir is reaped with TMPDIR */
    }
  }
}

process.exit(exit);
