#!/usr/bin/env bun
/**
 * Issue #2449 (epic #2424 item 3) — the two ceiling claims that are about the VERDICT
 * CHANNELS rather than the verdict itself, split from test-verify-timing-ceiling.ts for
 * the AGENTS.md §12 500-line cap. The ceiling's own cases (7a–7g) and the knob parse
 * live there; this file is the half that asks what the ceiling did to the streams other
 * consumers read.
 *
 * What is pinned:
 *
 *   1. Case 8 — with the ceiling on and no file over the bound, stdout is BYTE-IDENTICAL
 *      to the same run without the knob, and the opted-out stderr is the opted-in
 *      stderr with the timing lines deleted and nothing else changed. The ceiling is
 *      additive for every in-bounds file, which is the strongest claim available for a
 *      new arm: the tally, the `FAILED:` markers and the 800-char evidence window are
 *      all read from stdout.
 *   2. Case 9 — R5's other half. The driver does not read stdout; it reads the
 *      out-of-band report file. An offender must join `names` so that channel counts it
 *      too, on a run whose tests all PASSED. A change that stopped joining offenders
 *      would keep the stdout summary green and hand the driver `FAILED-TESTS: 0` on an
 *      exit-1 run — the shape the driver treats as unattributable.
 *   3. Case 13 — the ceiling's own half is a SEPARATE source file, and a run whose
 *      copied install is missing it must stop with 2 and name the file. The one failure
 *      a reader cannot tell apart from a clean run is the silent ratchet: no `CEILING:`
 *      line, no offender, exit 0, with the knob on and a file past the bound. It moved to
 *      test-verify-timing-ceiling-half.ts for #2813 — its three copied-lib boots were a
 *      third of this file's wall clock, and a copied-lib run is a seam of its own.
 *
 * Case 12 — the allow-list MATCHER — moved to test-verify-timing-listed.ts with this
 * file's split for the §12 cap: it is the only channel case that never starts the loop,
 * so it is a seam rather than a scatter.
 *
 * Why the file still costs about 27 s, and where the floor is. Every arm below needs a
 * run, a run's cost is the loop's ~1 s boot plus the LONGEST job's own sleep (the
 * record is a whole-second clock), and no sleep in here can drop: a fixture that must
 * sit PAST the bound has to clear it by a whole second, so 2 s against 1 s is already the
 * cheapest pair. The three arms of case 8 alone are 3 boots x a 2 s fixture — the set is
 * fixed because the byte-identity claim is about two runs of the SAME set. Nothing else
 * moves the wall clock: pool width (the set's three jobs run together at 3 jobs and the
 * TOTAL already reads `wall 2  sum 6`), the pool's 0.1 s poll tick, and the watchdog's
 * poll were each measured against the shipped loop and each changed the run by well under
 * half a second. The cost is the sleeps, which are the assertions.
 *
 * Durations sit well past the bound — far enough that a run several times as slow as
 * measured still lands on the right side of the verdict — and they are timers, not spin
 * loops: the loop's clock is bash `SECONDS`, so wall time is all the record needs and a
 * busy wait charged a core for every second of it while measuring nothing but its own
 * scheduler. The bound is on the cheap side of that pair: a verdict that needs a row
 * OVER the bound is satisfied by 2 s against 1 s (never sub-second — a 0.5 s fixture's
 * `TIME` row rounds down onto the bound and the case passes on nothing), and 4× is
 * reserved for the arms that assert a row is UNDER it. See the sibling file's header for
 * the ±50% swing that sets the margin.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  CEILING_OVER,
  FAIL,
  GENERATED,
  LIB,
  PASS,
  REPO,
  ceilingLines,
  env,
  mkdtempDirSync,
  removeAllowlist,
  removeGenerated,
  runLoop,
  stripTiming,
  writeAllowlist,
  writeGenerated,
} from "./lib/verify-loop-timing-harness.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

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
  const A = writeGenerated(GENERATED.channelsSlow, 2000);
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

// ------------------------- Case 9: R5's other half — the out-of-band report file

{
  // R5 says an offender is a NAMED failure, and the driver does not read stdout:
  // it reads the report file the loop writes when `VERIFY_REPORT_FILE` names a
  // path the driver pre-created (#1404), whose `FAILED-TESTS:` count is built from
  // the same `names` array the stdout summary is. test-verify-loop.ts pins that
  // channel for REAL failures only, so nothing pinned it for a ceiling offender: a
  // change that stopped joining offenders to `names` would keep the stdout summary
  // green and hand the driver `FAILED-TESTS: 0` on an exit-1 run — the exact shape
  // the driver treats as unattributable. Both halves are asserted on a run whose
  // tests all PASSED, so the only failure in the report is the clock.
  //
  // The path is ABSOLUTE, which also pins R4's key normalisation on this channel:
  // the loop records the caller's spelling verbatim, so the report carries an
  // absolute path while the offender reaches `names` only after `timing_key` has
  // reduced it to the list's key. A matcher that compared the raw string would
  // exempt nothing here and this assertion would go red.
  const dir = mkdtempDirSync(path.join(tmpdir(), "pi-2449-report-"));
  const report = path.join(dir, "report.txt");
  // The writer refuses anything but a regular file the caller created (a symlink
  // would make it an arbitrary-file writer), so the case pre-creates the path —
  // the state the driver's `O_EXCL` creates before it spawns the loop.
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

// ------------------------- Case 10: AC1's cost half — the list is read ONCE per run

{
  // "Read at most once per run, whatever the number of over-bound rows" is a count, and
  // a count is measured, not argued. `TIMING_ALLOWLIST_PROBE` names a file that gets
  // exactly one line per read of the list — one line per `awk` fork — so N over-bound
  // rows against a 1 s ceiling must still leave the file holding ONE line. This is the
  // assertion the cache exists to satisfy: the shape that preceded it forked `awk` twice
  // for every row past the bound, so a ten-row run read the list ten times.
  //
  // Three slow files, so the run has three offenders. The probe is handed to the loop
  // and read back by the case; nothing else writes it. The list names NO file, so every
  // row reaches it (an exempt row never asks the list a question and must not be
  // counted — see the probe's placement inside the loader).
  // Generated slow files, not the committed fixture: an exemption is keyed on a PATH,
  // and this run must exempt nothing so every row asks the list its question. Names from
  // `GENERATED.channelsMany`, which no other test file writes.
  //
  // 1 s ceiling against 2 s fixtures, never a sub-second fixture: the row the count
  // depends on is a whole-second floor, so the input has to sit at least a clear second
  // past the bound — 2 s against 1 s is the smallest pair for which `TIME 1` cannot be
  // the honest reading of a 2 s wait. The assertion is a COUNT of list reads over N
  // over-bound rows and does not care how far past the bound a row sits, so the cheap
  // side of the pair is the ceiling, not the fixture, and three rows cost two seconds
  // instead of eight.
  const rows = GENERATED.channelsMany.map((n) => writeGenerated(n, 2000));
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

// ------------------------- Case 11: AC2 — an armed run whose list cannot be read says so

{
  // The ceiling is fail-CLOSED: a list that is absent, unreadable, or parses to nothing
  // exempts nothing. That half was already pinned. What was NOT pinned is that it says
  // so — an operator who armed the ratchet against a wrong path read a run that failed
  // every slow file and printed nothing about the list, so the obvious next move was to
  // widen it. Each state below must print exactly ONE warning naming the path (one per
  // RUN, not per row: the loader returns before its gate), must still exempt nothing,
  // and must still fail the offender.
  //
  // The pair is 1 s against a 2 s fixture. The verdict these arms pin is ONE offender
  // row per run, and a row only has to be over the bound: the smallest whole-second
  // pair that cannot be read back as in bounds is 2 s against 1 s, so the case buys the
  // same verdict for two seconds of fixture instead of eight. A sub-second fixture is
  // not the cheap option — its `TIME` row would round down onto the bound and the arm
  // would pass on a run that had nothing to report.
  const env = {
    PI_ENSEMBLE_VERIFY_TIMING_CEILING_S: "1",
    FIXTURE_CEILING_MS: "2000",
    PI_ENSEMBLE_VERIFY_TEST_JOBS: "2",
  };
  const missing = path.join(mkdtempDirSync(path.join(tmpdir(), "pi-2465-nolist-")), "nope.json");

  // An EMPTY list that exists, and an UNREADABLE one that exists — both built once and
  // shared by the three arms below, since each arm only varies which path the loop is
  // pointed at.
  const emptyList = writeAllowlist([]);
  const unreadableDir = mkdtempDirSync(path.join(tmpdir(), "pi-2465-unreadable-"));
  const unreadable = path.join(unreadableDir, "timing-allowlist.json");
  try {
    writeFileSync(unreadable, JSON.stringify({ entries: [{ file: "x.ts", seconds: 9 }] }));
    chmodSync(unreadable, 0o000);
  } catch {
    /* an unreadable fixture this host will not produce is skipped by the arm below */
  }

  const arms: [string, string][] = [
    ["absent", missing],
    ["unreadable", unreadable],
    ["empty", emptyList],
  ];
  try {
    for (const [state, list] of arms) {
      if (state === "unreadable" && !existsSync(unreadable)) continue;
      const r = runLoop([PASS, CEILING_OVER], { ...env, TIMING_ALLOWLIST: list });
      const warns = r.stderr
        .split("\n")
        .filter((l) => /^warn: verify-loop: timing ceiling is on but/.test(l));
      // Bind the single warning rather than optional-chaining it into the boolean: the
      // length guard says there is exactly one row, and the bound row is what has to
      // name the path this arm handed the loop.
      const warn = warns[0];
      assert(
        warns.length === 1 && warn !== undefined && warn.includes(list),
        `case 11: an armed run whose list is ${state} prints ONE warning naming the path (got ${JSON.stringify(warns)})`,
      );
      assert(
        ceilingLines(r.stderr).length === 1 && r.status === 1,
        `case 11: a ${state} list exempts NOTHING — the verdict is unchanged, the offender still fails (status ${r.status})`,
      );
    }
    // The witness that this is not a vacuous green: a run whose list IS readable prints
    // no such warning at all, so the warning is about the list and not about the run.
    const good = writeAllowlist([
      { file: "smoke-tests/fixtures/verify-loop/fixture-ceiling-over.ts", seconds: 9 },
    ]);
    try {
      const r = runLoop([PASS, CEILING_OVER], { ...env, TIMING_ALLOWLIST: good });
      assert(
        !/timing ceiling is on but/.test(r.stderr),
        `case 11: canary — a readable list prints no list warning (stderr ${JSON.stringify(r.stderr.slice(0, 200))})`,
      );
    } finally {
      removeAllowlist(good);
    }
  } finally {
    removeAllowlist(emptyList);
    try {
      chmodSync(unreadable, 0o600);
    } catch {
      /* already gone */
    }
    try {
      rmSync(unreadableDir, { recursive: true, force: true });
    } catch {
      /* a leftover scratch dir is reaped with TMPDIR */
    }
  }
}

process.exit(exit);
