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
import { writeFileSync } from "node:fs";
import { noteCycleDeadline, runWithCycleClock } from "../src/cycle-deadline-clock.ts";
import { maxMinutesLimit, parseMaxMinutes } from "../src/dispatch-budget-params.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { reviewDeps } from "../src/lean/review-deps.ts";
import type { BudgetArms } from "../src/lean/step-budget.ts";
import { adversarialChildBoundMs } from "../src/review-bounds.ts";
import { lensChildBoundMs } from "../src/spawn-child-bound.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";
import { directGateWallMs } from "../src/lean-direct-gate-wall.ts";
import { passClock } from "../src/lean-direct-proof-fix-round.ts";
import * as proofChecks from "../src/lean-direct-proof-review-checks.ts";
import { DERIVE_DEFAULT_BUDGET } from "../src/lean/derive-budget.ts";
import { deriveBudget } from "../src/lean/spec-derive.ts";
import { armBudget } from "../src/lean/step-budget.ts";
import { createWallClockBackstop, spawnWallClockMs } from "../src/spawn-supervision.ts";
import { spawnBackstopMs } from "../src/spawn-support.ts";
import { withEnv } from "./lib/env-scope.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { PROJECT_SUITE, SOURCE_WRITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";
import {
  BRANCH,
  cleanupRoots,
  ctxFor,
  depsWith,
  git,
  makeRepo,
  result,
  runStep,
  setup,
} from "./lib/lean-review-fixtures.ts";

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

// ── B6: the spec-derive child's minutes (was 10) ─────────────────────────────
// A child: the silence detectors end it if it hangs; turns and tokens still cap it.
{
  assert(
    !Object.hasOwn(DERIVE_DEFAULT_BUDGET, "minutes"),
    `B6: the shipped derive row carries no minutes (got ${String(DERIVE_DEFAULT_BUDGET.minutes)})`,
  );
  const arms = armBudget(deriveBudget());
  assert(
    arms.opts.childBoundMs === undefined,
    `B6: a derive child with no repository row is armed with no minute bound (got ${String(arms.opts.childBoundMs)})`,
  );
  assert(
    arms.fired({ role: "explore", ok: true, ms: 3 * HOUR } as never) === undefined,
    "B6: a derive child that ran three hours is no budget breach",
  );
  assert(
    DERIVE_DEFAULT_BUDGET.turns === 30 && DERIVE_DEFAULT_BUDGET.tokens === 2_000_000,
    "B6: the turn and token ceilings stay",
  );
  const row = deriveBudget({
    version: 1,
    autoMerge: false,
    verify: {},
    budgets: { derive: { turns: 5, tokens: 1000, minutes: 2 } },
  });
  assert(
    armBudget(row).opts.childBoundMs === 2 * 60_000,
    "B6: a .pi/work.json budgets.derive.minutes still bounds the child",
  );
}

// ── D16: the direct gate's wall (was 10 min) ────────────────────────────────
// Every leg keeps its own per-run timeout (the verify tier's), so a hung suite is still ended.
await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: undefined }, async () => {
  assert(
    directGateWallMs() === undefined,
    `D16: absent PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS is no wall (got ${String(directGateWallMs())})`,
  );
});
for (const [raw, want] of [
  ["0", undefined],
  ["1000", 1000],
] as const) {
  await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: raw }, async () => {
    assert(directGateWallMs() === want, `D16: "${raw}" reads as ${String(want)}`);
  });
}
{
  // The gate reads its clock with Date.now(): every read here is eleven minutes later than the
  // last, so each leg starts past the old ten-minute wall. With no wall it still runs and grades.
  const realNow = Date.now;
  let reads = 0;
  Date.now = () => realNow() + reads++ * 11 * 60_000;
  let verdict: string | undefined;
  try {
    const ran = await withEnv(
      {
        PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
        PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
        PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: undefined,
      },
      () =>
        runDirectCase({
          turns: [{ writes: SOURCE_WRITE }],
          directFirst: true,
          telemetryGate: { verify: PROJECT_SUITE, testDir: "tests" },
          suiteFiles: suiteFilesOf("tests/retry_test.ts"),
        }),
    );
    verdict = ran.result.run.steps.find((s) => s.state === "direct")?.outcome?.directVerify
      ?.verdict;
  } finally {
    Date.now = realNow;
  }
  assert(
    verdict === "green",
    `D16: a gate whose legs run past the old 10 min is not cut, and grades (got ${String(verdict)})`,
  );
}

// ── PROOF_CHECKS_TOTAL_MS: the proof checks' shared total (was 15 min) ───────
// Each check run keeps its own per-run timeout (PROOF_CHECK_TIMEOUT_MS); the number of runs is
// finite (PROOF_MAX_FINDINGS × PROOF_RUNS, head and base), so the checks still end.
{
  assert(
    !("PROOF_CHECKS_TOTAL_MS" in proofChecks),
    "PROOF: no shipped total cap on one review's check runs",
  );
  assert(
    proofChecks.PROOF_CHECK_TIMEOUT_MS === 3 * 60_000,
    "PROOF: the per-run timeout (the hang guard on one check process) stays",
  );
  const realNow = Date.now;
  const start = realNow();
  let offset = 0;
  Date.now = () => start + offset;
  let stop: string | undefined;
  try {
    const clock = passClock({ stopped: () => undefined });
    offset = 2 * HOUR;
    stop = clock.stop();
  } finally {
    Date.now = realNow;
  }
  assert(
    stop === undefined,
    `PROOF: checks two hours into a pass are not stopped by a total cap (got ${String(stop)})`,
  );
  let stepStop: string | undefined;
  try {
    stepStop = passClock({ stopped: () => "the cycle deadline's reserve" }).stop();
  } finally {
    Date.now = realNow;
  }
  assert(
    stepStop === "the cycle deadline's reserve",
    "PROOF: the step's own stop (its deadline reserve) still stops the checks",
  );
}

cleanupRoots();

process.exit(failed);
