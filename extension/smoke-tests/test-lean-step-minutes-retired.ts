#!/usr/bin/env bun
/**
 * lean #2753 — no lean step is killed or wrapped up because a built-in minute guess ran out.
 *
 * The shipped `DEFAULT_BUDGETS` carried a `minutes` row for specify, build, challenge and
 * review (20 / 45 / 15 / 30). Each became a child bound — a wrap-up steer, then a kill — and
 * the review row became the step's own wall. The right length depends on the endpoint's token
 * speed, so the rows were guesses. This file pins the contract that replaced them:
 *
 *   (a) the shipped rows carry NO minutes: absent, not zero;
 *   (b) no deadline and no repository minutes → a slow stub child is armed with no child
 *       bound (no steer, no kill on minutes) and the review step's wall never fires;
 *   (c) a host deadline still bounds the child — with no minutes row at all — through the
 *       existing derived bound, and its kill lands inside deadline + allowance;
 *   (d) an explicit `budgets.<state>.minutes` in the repository's `.pi/work.json` is honoured,
 *       for the child bound and for the review step's wall.
 */

import { execp } from "../src/exec.ts";
import { stepChildBound } from "../src/lean-step-bound.ts";
import {
  DEFAULT_BUDGETS,
  type WorkConfig,
  defaultConfig,
  loadWorkConfig,
} from "../src/lean/config.ts";
import { stepBound } from "../src/lean/review-bound.ts";
import { type BudgetOpts, armBudget } from "../src/lean/step-budget.ts";
import { withEnv } from "./lib/env-scope.ts";
import { configWithRunner } from "./lib/lean-build-asserts.ts";
import { runBuild } from "./lib/lean-build-fixture.ts";
import { makeRepo } from "./lib/lean-config-fixture.ts";
import { ALLOWANCE_MS, ctxWith, panelEnv } from "./lib/lean-step-bound-arms.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    failed = 1;
  }
}

const START = 1_700_000_000_000;
const HOUR = 3_600_000;
/** A child far slower than any retired guess: three hours, finished, not killed. */
const SLOW_CHILD = { ok: true, ms: 3 * HOUR };
const STEPS = ["specify", "build", "challenge", "review"] as const;

// ── (a) the shipped rows carry no minutes ────────────────────────────────────
for (const state of STEPS) {
  const row = DEFAULT_BUDGETS[state];
  assert(
    row !== undefined && row.minutes === undefined && !Object.hasOwn(row, "minutes"),
    `(a) DEFAULT_BUDGETS.${state} has no minutes (absent, not zero) (got ${String(row?.minutes)})`,
  );
  assert(
    defaultConfig().budgets[state]?.minutes === undefined,
    `(a) defaultConfig().budgets.${state}.minutes is absent`,
  );
}

// ── (b) no deadline, no repository minutes: nothing armed on minutes ─────────
for (const state of STEPS) {
  const ctx = ctxWith({ issue: 2753, state, now: START, startedAt: START });
  const row = defaultConfig().budgets[state];
  const bound = stepChildBound(ctx, (row?.minutes ?? 0) * 60_000, state);
  const arms = await withEnv(panelEnv(), async () => armBudget(row, undefined, bound));
  const opts = arms.opts;
  assert(
    opts.childBoundMs === undefined,
    `(b) ${state}: no deadline and no row arms no child bound — no steer, no kill (got ${String(opts.childBoundMs)})`,
  );
  assert(
    arms.fired({ role: "developer", ok: true, ms: 3 * HOUR } as never) === undefined,
    `(b) ${state}: a three-hour child that finished is no budget breach`,
  );
}
{
  const armedOpts: BudgetOpts[] = [];
  let r!: Awaited<ReturnType<typeof runBuild>>;
  await withEnv(panelEnv(), async () => {
    r = await runBuild({
      issue: 2753,
      config: configWithRunner(),
      clock: { now: () => START },
      buildStartedAt: START,
      dispatchResults: () => SLOW_CHILD,
      armedOpts,
    });
  });
  assert(armedOpts.length > 0, `(b) the build step dispatched (${String(armedOpts.length)})`);
  assert(
    armedOpts.every((o) => o.childBoundMs === undefined),
    `(b) the real build step hands a slow child no minute bound (got ${JSON.stringify(armedOpts.map((o) => o.childBoundMs))})`,
  );
  assert(
    r.outcome?.kind !== "budget",
    `(b) and its verdict is not a minutes stop (got ${JSON.stringify(r.outcome)})`,
  );
}
{
  // The review step's own wall, ten hours into the step with no deadline: absent minutes
  // must read as unbounded, never as "no time left".
  const ctx = ctxWith({ issue: 2753, state: "review", now: START, startedAt: START });
  const stop = await withEnv(panelEnv(), async () =>
    stepBound(ctx, defaultConfig().budgets.review?.minutes ?? 0, START + 10 * HOUR),
  );
  assert(!stop.live, "(b) the review wall does not stop a step with no row and no deadline");
}

// ── (c) a deadline still bounds every child, with no minutes row ────────────
for (const state of STEPS) {
  const deadlineMs = START + 10 * HOUR;
  const ctx = ctxWith({ issue: 2753, state, now: START, startedAt: START, deadlineMs });
  const row = defaultConfig().budgets[state];
  const arms = await withEnv(panelEnv(), async () =>
    armBudget(row, undefined, stepChildBound(ctx, (row?.minutes ?? 0) * 60_000, state)),
  );
  const bound = arms.opts.childBoundMs;
  // The deadline, not a row, set this bound, so it carries its own grace: no configured
  // grace can push the kill past the line.
  const grace = arms.opts.childBoundGraceMs;
  assert(
    bound !== undefined &&
      grace !== undefined &&
      bound > 0 &&
      bound + grace <= deadlineMs - START + ALLOWANCE_MS,
    `(c) ${state}: a 10 h deadline bounds the child with no row, kill inside deadline + allowance (bound ${String(bound)}, grace ${String(grace)})`,
  );
  const trio = arms.fired({
    role: "developer",
    ok: false,
    ms: bound ?? 0,
    killCause: "child-bound",
  } as never);
  assert(
    trio?.limit === "minutes" && trio.value > 0 && Number.isSafeInteger(trio.value),
    `(c) ${state}: the deadline's stop names a positive minute value the validator accepts (got ${JSON.stringify(trio)})`,
  );
}
{
  const armedOpts: BudgetOpts[] = [];
  const deadlineMs = START + 2 * HOUR;
  await withEnv(panelEnv(), async () => {
    await runBuild({
      issue: 2754,
      config: configWithRunner(),
      clock: { deadlineMs, now: () => START },
      buildStartedAt: START,
      dispatchResults: () => SLOW_CHILD,
      armedOpts,
    });
  });
  const first = armedOpts[0];
  assert(
    first?.childBoundMs !== undefined &&
      first.childBoundMs + (first.childBoundGraceMs ?? 0) <= deadlineMs - START + ALLOWANCE_MS,
    `(c) the real build step still bounds its child by the deadline (got ${JSON.stringify(first)})`,
  );
}
{
  const ctx = ctxWith({
    issue: 2753,
    state: "review",
    now: START,
    startedAt: START,
    deadlineMs: START + HOUR,
  });
  const stop = await withEnv(panelEnv(), async () => stepBound(ctx, 0, START + 50 * 60_000));
  assert(
    stop.live && stop.limit === "cycle-deadline",
    `(c) the review wall still stops inside the deadline reserve (got ${JSON.stringify(stop)})`,
  );
}

// ── (d) explicit repository minutes are honoured ─────────────────────────────
{
  const work = JSON.stringify({
    version: 1,
    budgets: { build: { minutes: 7 }, review: { minutes: 5 }, specify: { turns: 9 } },
  });
  const { repoRoot, baseSha, cleanup } = makeRepo({ ".pi/work.json": work });
  let cfg!: WorkConfig;
  try {
    cfg = await loadWorkConfig(execp, repoRoot, baseSha);
  } finally {
    cleanup();
  }
  assert(cfg.budgets.build?.minutes === 7, `(d) the file's build minutes load as 7`);
  assert(
    cfg.budgets.specify?.minutes === undefined && cfg.budgets.specify?.turns === 9,
    `(d) a row the file gives no minutes keeps minutes absent (got ${String(cfg.budgets.specify?.minutes)})`,
  );
  const armedOpts: BudgetOpts[] = [];
  await withEnv(panelEnv(), async () => {
    await runBuild({
      issue: 2755,
      config: { ...configWithRunner(), budgets: cfg.budgets },
      clock: { now: () => START },
      buildStartedAt: START,
      dispatchResults: () => SLOW_CHILD,
      armedOpts,
    });
  });
  assert(
    armedOpts[0]?.childBoundMs === 7 * 60_000,
    `(d) the build child is bounded by the repository's 7 minutes (got ${String(armedOpts[0]?.childBoundMs)})`,
  );
  const ctx = ctxWith({ issue: 2753, state: "review", now: START, startedAt: START });
  const stop = await withEnv(panelEnv(), async () =>
    stepBound(ctx, cfg.budgets.review?.minutes ?? 0, START + 6 * 60_000),
  );
  assert(
    stop.live && stop.limit === "step-minutes" && stop.value === 5,
    `(d) the review wall honours the repository's 5 minutes (got ${JSON.stringify(stop)})`,
  );
}

// ── (e) a sibling child bound is reported as what fired, never as turns ──────
// A review child ended by ANOTHER bound (lens 30 min, adversarial 30 min, fixer 20 min) arrives
// with `killCause: "child-bound"` while the step's own row arms no minutes. It must read as that
// bound's minutes, not as "turns 400 exceeded (used 0)" — a ceiling the child never reached.
{
  const ctx = ctxWith({ issue: 2753, state: "review", now: START, startedAt: START });
  const row = defaultConfig().budgets.review;
  const arms = await withEnv(panelEnv(), async () =>
    armBudget(row, undefined, stepChildBound(ctx, 0, "review")),
  );
  const stamped = arms.fired({
    role: "developer",
    ok: false,
    ms: 31 * 60_000,
    killCause: "child-bound",
    killBudgetMs: 20 * 60_000,
  } as never);
  assert(
    stamped?.limit === "minutes" && stamped.value === 20 && stamped.used === 31,
    `(e) a sibling 20-min bound reads as minutes 20, used 31 (got ${JSON.stringify(stamped)})`,
  );
  const unstamped = arms.fired({
    role: "adversarial-developer",
    ok: false,
    ms: 31 * 60_000,
    killCause: "child-bound",
  } as never);
  assert(
    unstamped?.limit === "minutes" && unstamped.used === 31,
    `(e) a child-bound kill with no stamped bound still reads as minutes, not turns (got ${JSON.stringify(unstamped)})`,
  );
}

process.exit(failed);
