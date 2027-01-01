#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-review-deps-seat-flag — the ONE line that carries the proof reviewer's
 * seat flag into `spawnSpecialist` is observed (#2969 review round 1, attack MEDIUM).
 *
 * `lean/review-deps.ts` is the production dispatch the lean `review` step runs on, and the seat
 * flag (`SpawnOptions.reviewerSeat`) is the only thing that puts the proof reviewer — a `developer`
 * child by necessity — under the repeated-message bound. The step-side rows stub
 * `ReviewDeps.dispatch`, so they assert what the STEP handed the seam and go on green when the
 * seam drops the flag on its way to the spawner: deleting the pass-through line leaves every
 * suite in the repo green. These two rows drive the real `reviewDeps(...).dispatch` against an
 * injected spawner and read the `SpawnOptions` object it was handed.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import type { SpawnOptions } from "../src/pi-event-shapes.ts";
import type { DispatchResult } from "../src/types.ts";

const { assert, failures } = makeAssert();

/** What the last `spawnSpecialist` call was handed, set by the module mock below. */
let handed: SpawnOptions | undefined;
let calls = 0;

const RESULT: DispatchResult = {
  role: "developer",
  ok: true,
  exitCode: 0,
  ms: 1,
  text: "REVIEW: DONE",
  toolUses: [],
};

// The mock is installed before the module is imported, so `reviewDeps`'s own `import` of
// `spawn.ts` resolves to this — the seam the row is about, with no Pi and no token.
// It declares EVERY export a transitive static import of spawn.ts names (`makeRunId`,
// `buildChildArgs`, `buildCwdHint`): bun's `mock.module` replaces the module record
// wholesale, so an export the mock omits is a load-time SyntaxError for any importer
// that names it (test-lens-kill-ledger.ts documents the same bun constraint).
const { mock } = await import("bun:test");
mock.module("../src/spawn.ts", () => ({
  spawnSpecialist: async (_spec: unknown, opts: SpawnOptions = {}) => {
    calls++;
    handed = opts;
    return RESULT;
  },
  makeRunId: () => "run-seat-flag",
  buildChildArgs: () => [],
  buildCwdHint: (cwd: string | undefined) => cwd ?? "",
}));
const { reviewDeps } = await import("../src/lean/review-deps.ts");

const spec = { role: "developer", prompt: "review the range", cwd: process.cwd() };

// (R1) the flag is passed through: what the step asked for is what the spawner received.
{
  calls = 0;
  handed = undefined;
  const deps = reviewDeps(false);
  const r = await deps.dispatch(spec, { reviewerSeat: true });
  assert(calls === 1 && r.ok, `(R1) the production dispatch reaches the spawner (${String(calls)})`);
  assert(
    handed?.reviewerSeat === true,
    `(R1) the SpawnOptions handed to spawnSpecialist carry the seat flag (${String(handed?.reviewerSeat)})`,
  );
}

// (R3) the token ceiling travels with the abort and progress hook; without this pass-through the
// abort could fire while the budget-progress steer had no denominator and stayed inert.
{
  calls = 0;
  handed = undefined;
  const controller = new AbortController();
  const onProgress = () => undefined;
  const deps = reviewDeps(false);
  await deps.dispatch(spec, {
    budgetTokens: 60_000_000,
    signal: controller.signal,
    onProgress,
  });
  assert(calls === 1, `(R3) the budgeted dispatch reaches the spawner (${String(calls)})`);
  assert(
    handed?.budgetTokens === 60_000_000 && handed.signal === controller.signal && handed.onProgress === onProgress,
    `(R3) the token ceiling, abort and progress hook all reach the spawn (${JSON.stringify(handed ?? null).slice(0, 160)})`,
  );
}

// (R2) and it is not invented: a worker dispatch of the same step (the direct builder, the finisher) carries
// no flag, so the bound cannot be widened to every child of the step by the seam.
{
  calls = 0;
  handed = undefined;
  const deps = reviewDeps(false);
  await deps.dispatch(spec, {});
  assert(calls === 1, `(R2) the plain dispatch reaches the spawner (${String(calls)})`);
  assert(
    handed !== undefined && !("reviewerSeat" in handed),
    `(R2) a dispatch without the flag carries NONE to the spawner (${JSON.stringify(handed ?? null).slice(0, 120)})`,
  );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-review-deps-seat-flag");
