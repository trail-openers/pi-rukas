#!/usr/bin/env bun
/**
 * Issue #2449 (epic #2424 item 3) / #2465 / #2813 — AC2: an armed run whose allow-list
 * cannot be read SAYS SO, and still exempts nothing. Split from
 * test-verify-timing-ceiling-channels.ts for #2813: four boots of the armed loop over
 * one two-file set, and the case is a seam of its own — it is the only channel case
 * about what the ceiling PRINTS ABOUT ITS OWN CONFIGURATION rather than about a verdict.
 *
 * What is pinned (case 11 of the file it came from):
 *
 *   The ceiling is fail-CLOSED: a list that is absent, unreadable, or parses to nothing
 *   exempts nothing. That half was already pinned. What was NOT pinned is that it says
 *   so — an operator who armed the ratchet against a wrong path read a run that failed
 *   every slow file and printed nothing about the list, so the obvious next move was to
 *   widen it. Each state must print exactly ONE warning naming the path (one per RUN,
 *   not per row: the loader returns before its gate), must still exempt nothing, and must
 *   still fail the offender.
 *
 * Why four boots and no sharing between them. The three unreadable states are three
 * different shapes of "cannot be read" — absent, unreadable, empty — and each is a
 * distinct branch of the loader's gate; a run pointed at one cannot answer about another.
 * The fourth arm is the witness that this is not a vacuous green: a run whose list IS
 * readable prints no such warning at all, so the warning is about the list and not about
 * the run. Without it the three reds below are consistent with a loader that warns always.
 * The files run two-at-a-time (`PI_ENSEMBLE_VERIFY_TEST_JOBS` pinned per spawn, not
 * inherited): width changes only the run's WALL time, never a job's own `TIME` row, and
 * every assertion here reads rows, not the wall.
 *
 * Why the durations are what they are. The pair is 1 s against a 2 s fixture. The verdict
 * these arms pin is ONE offender row per run, and a row only has to be over the bound:
 * the smallest whole-second pair that cannot be read back as in bounds is 2 s against 1 s,
 * so the case buys the same verdict for two seconds of fixture instead of eight. A
 * sub-second fixture is not the cheap option — its `TIME` row would round down onto the
 * bound and the arm would pass on a run that had nothing to report. The durations are
 * timers, not spin loops: the loop's clock is bash `SECONDS`, so wall time is all the
 * record needs and a busy wait charged a core for every second of it while measuring
 * nothing but its own scheduler. See the sibling file's header for the ±50% swing that
 * sets the margin.
 *
 * Why the offender is generated and not the committed `fixture-ceiling-over.ts`. The
 * committed pair is the allow-list gate's own subject — the shipped list names it, and
 * this file's readable arm exempts it by key. A name only this file writes keeps the
 * exemption a claim about a KEY rather than about a fixture another gate is editing.
 */
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  GENERATED,
  PASS,
  ceilingLines,
  mkdtempDirSync,
  removeAllowlist,
  removeGenerated,
  runLoop,
  writeAllowlist,
  writeGenerated,
} from "./lib/verify-loop-timing-harness.ts";
import { assert, exit } from "./lib/assert-rig.ts";

// ------------------------- Case 11: AC2 — an armed run whose list cannot be read says so

{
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
  const slow = writeGenerated(GENERATED.listSlow, 2000);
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
      const r = runLoop([PASS, slow], { ...env, TIMING_ALLOWLIST: list });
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
      { file: `smoke-tests/fixtures/verify-loop/${GENERATED.listSlow}`, seconds: 9 },
    ]);
    try {
      const r = runLoop([PASS, slow], { ...env, TIMING_ALLOWLIST: good });
      assert(
        !/timing ceiling is on but/.test(r.stderr),
        `case 11: canary — a readable list prints no list warning (stderr ${JSON.stringify(r.stderr.slice(0, 200))})`,
      );
    } finally {
      removeAllowlist(good);
    }
  } finally {
    removeGenerated(slow);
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
