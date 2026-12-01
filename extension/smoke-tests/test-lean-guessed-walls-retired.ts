#!/usr/bin/env bun
/**
 * lean #2759 — no built-in wall-clock guess ends a child, a gate leg or a proof check.
 *
 * #2753 retired the lean step minutes. The walls below were the guesses that remained: each
 * one killed (or stopped) work after a fixed number of minutes chosen without knowing the
 * endpoint's token speed. The contract that replaced each of them, one section per wall:
 *
 *   absent setting → no wall: a child or leg running far past the old default is not ended
 *                    by it;
 *   explicit setting → the wall still applies, exactly as configured;
 *   the host deadline → still bounds it, where it bounded it before.
 *
 * What still ends a hung process is named beside each section: the silence detectors (E1/E2)
 * for a child, a per-run timeout for a single command.
 */

import type { ChildProcess } from "node:child_process";
import { noteCycleDeadline, runWithCycleClock } from "../src/cycle-deadline-clock.ts";
import { maxMinutesLimit, parseMaxMinutes } from "../src/dispatch-budget-params.ts";
import { createWallClockBackstop, spawnWallClockMs } from "../src/spawn-supervision.ts";
import { spawnBackstopMs } from "../src/spawn-support.ts";
import { withEnv } from "./lib/env-scope.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    failed = 1;
  }
}

const HOUR = 3_600_000;
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── C2: the spawn wall-clock backstop (was 2 h) ──────────────────────────────
// Every spawned child keeps the model-silence and tool-silence detectors (E1/E2), which end a
// hung child; a long but live child is no longer killed on elapsed time alone.
await withEnv({ PI_ENSEMBLE_SPAWN_TIMEOUT_MS: undefined }, async () => {
  assert(
    spawnBackstopMs() === undefined,
    `C2: no PI_ENSEMBLE_SPAWN_TIMEOUT_MS → no backstop (got ${String(spawnBackstopMs())})`,
  );
  const wall = spawnWallClockMs(undefined, Date.now());
  assert(
    wall.timeoutMs === Number.POSITIVE_INFINITY && !wall.clamped,
    `C2: a spawn outside any cycle deadline arms no wall (got ${JSON.stringify(wall)})`,
  );
  // A wall of "forever" must never reach setTimeout: node fires an overflowing delay at once.
  let fired = false;
  const stop = createWallClockBackstop({
    child: {} as ChildProcess,
    timeoutMs: wall.timeoutMs,
    onTimeout: () => {
      fired = true;
      return true;
    },
  });
  await tick(30);
  stop();
  assert(!fired, "C2: a child far past the old 2 h is not ended by the backstop");
  const limit = maxMinutesLimit();
  assert(
    limit === undefined && parseMaxMinutes(3 * 60) === 3 * HOUR,
    `C2: with no backstop a PM's maxMinutes has no backstop ceiling (limit ${String(limit)})`,
  );
});
await withEnv({ PI_ENSEMBLE_SPAWN_TIMEOUT_MS: "2000" }, async () => {
  assert(spawnBackstopMs() === 2000, "C2: an explicit PI_ENSEMBLE_SPAWN_TIMEOUT_MS still applies");
  assert(
    spawnWallClockMs(undefined, Date.now()).timeoutMs === 2000,
    "C2: and the spawn arms it as its wall",
  );
});
await withEnv({ PI_ENSEMBLE_SPAWN_TIMEOUT_MS: undefined }, async () => {
  const now = Date.now();
  const wall = await runWithCycleClock(async () => {
    noteCycleDeadline(now + HOUR, 8 * 60_000, "build");
    return spawnWallClockMs(undefined, now);
  });
  assert(
    wall.clamped && wall.timeoutMs <= HOUR,
    `C2: a host deadline still bounds the child with no backstop (got ${JSON.stringify(wall)})`,
  );
});

process.exit(failed);
