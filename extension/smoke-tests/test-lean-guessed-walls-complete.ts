#!/usr/bin/env bun
/** Regression rows for the remaining guessed walls and for bounds read at dispatch. */
import assert from "node:assert/strict";
import { askReviewerOnce } from "../src/lean-direct-proof-review-reask.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { directProofClock } from "../src/lean-direct-proof-clock.ts";
import { DEFAULT_BUDGETS, defaultConfig } from "../src/lean/config.ts";
import { ciTierBudgetMs } from "../src/lean/ci-tier-budget.ts";
import { VERIFY_PROCESS_TIMEOUT_MS, tierTimeoutMs } from "../src/lean/tier-minutes.ts";
import { armBudget } from "../src/lean/step-budget.ts";
import { runTier } from "../src/lean/verify-steps.ts";
import type { DispatchResult } from "../src/types.ts";
import { withEnv } from "./lib/env-scope.ts";

// D2/B5: an absent project or CI setting is no wall; an explicit setting still is.
assert.equal(tierTimeoutMs({}), undefined, "D2: no tierMinutes means no tier wall");
assert.equal(tierTimeoutMs({ tierMinutes: 90 }), 90 * 60_000, "D2: an explicit tier wall remains");
assert.equal(DEFAULT_BUDGETS.ci.minutes, undefined, "B5: the shipped CI row has no minute wall");
assert.equal(defaultConfig().budgets.ci.minutes, undefined, "B5: defaults do not reintroduce the row");
assert.equal(
  ciTierBudgetMs({ run: {}, now: () => 0 } as never, undefined, undefined),
  undefined,
  "B5: no CI row and no deadline means no tier timeout",
);
assert.equal(
  ciTierBudgetMs({ run: {}, now: () => 0 } as never, undefined, 7),
  7 * 60_000,
  "B5: an explicit CI row still supplies its timeout",
);

// The actual tier executor receives only the named last-resort process guard when neither the
// project nor the caller set a tier wall. The clock jumps past the old 30-minute tier wall; that
// retired wall would reject this run, while the process guard is still above it.
{
  const realNow = Date.now;
  let now = realNow();
  const started = now;
  Date.now = () => now;
  try {
    let seen: { timeout?: number } | undefined;
    const result = await runTier("full", "true", "/tmp", (async (_cmd: string, opts?: { timeout?: number }) => {
      seen = opts;
      now += 31 * 60_000;
      if (opts?.timeout !== undefined && now - started > opts.timeout)
        throw Object.assign(new Error("timed out"), { killed: true, timedOutKill: true });
      return { stdout: "", stderr: "" };
    }) as never);
    assert.equal(result.kind, "pass", "D2: a tier past the old wall is not killed by it");
    assert.equal(
      seen?.timeout,
      VERIFY_PROCESS_TIMEOUT_MS,
      "D2: no tier wall, but the single process keeps its named hang guard",
    );
  } finally {
    Date.now = realNow;
  }
}

// The re-ask has no fallback wall of its own. With an operator ceiling and no armed budget,
// that ceiling is passed; with both ceilings, the smaller one is passed.
await withEnv({ PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: undefined }, async () => {
  let delivered: number | undefined;
  const budget = armBudget({ turns: 0, tokens: 0 });
  await askReviewerOnce(
    {
      continueSession: async (args) => {
        delivered = args.boundMs;
        return { ok: true, text: "REVIEW: DONE" };
      },
    },
    {
      reviewer: { transcriptPath: "session", role: "developer" } as DispatchResult,
      cwd: "/tmp",
      writeFence: { root: "/tmp", repo: "/tmp", scratch: "/tmp" },
      budget,
      role: "proof-reviewer",
      rows: [],
    },
    "prompt",
  );
  assert.equal(delivered, undefined, "review-fixer re-ask: no setting means no wall");
});
await withEnv({ PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: "300000" }, async () => {
  let delivered: number | undefined;
  await askReviewerOnce(
    {
      continueSession: async (args) => {
        delivered = args.boundMs;
        return { ok: true, text: "REVIEW: DONE" };
      },
    },
    {
      reviewer: { transcriptPath: "session", role: "developer" } as DispatchResult,
      cwd: "/tmp",
      writeFence: { root: "/tmp", repo: "/tmp", scratch: "/tmp" },
      budget: armBudget({ turns: 0, tokens: 0 }),
      role: "proof-reviewer",
      rows: [],
    },
    "prompt",
  );
  assert.equal(delivered, 300_000, "no armed budget: the role ceiling reaches the ask");
  delivered = undefined;
  await askReviewerOnce(
    {
      continueSession: async (args) => {
        delivered = args.boundMs;
        return { ok: true, text: "REVIEW: DONE" };
      },
    },
    {
      reviewer: { transcriptPath: "session", role: "developer" } as DispatchResult,
      cwd: "/tmp",
      writeFence: { root: "/tmp", repo: "/tmp", scratch: "/tmp" },
      budget: armBudget({ turns: 0, tokens: 0, minutes: 4 }),
      role: "proof-reviewer",
      rows: [],
    },
    "prompt",
  );
  assert.equal(delivered, 4 * 60_000, "role and seat ceilings: the smaller value reaches the ask");
});

// A budget arm made before a path re-ask may be stale. The ask must re-arm at the call instant,
// rather than reuse the arm captured while the path checks were running.
{
  let now = 1_000;
  const deadline = now + 1_000_000;
  const ctx = {
    run: { deadlineMs: deadline },
    steps: [{ state: "review", startedAt: 0 }],
    stepKey: "7:review:0",
    now: () => now,
  } as never;
  const clock = directProofClock(ctx, { turns: 0, tokens: 0 });
  const stale = clock.arm();
  now += 60_000;
  const expected = clock.arm().opts.childBoundMs;
  let delivered: number | undefined;
  await withEnv({ PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: "900000" }, async () => {
    await askReviewerOnce(
      {
        continueSession: async (args) => {
          delivered = args.boundMs;
          return { ok: true, text: "REVIEW: DONE" };
        },
      },
      {
        reviewer: { transcriptPath: "session", role: "developer" } as DispatchResult,
        cwd: "/tmp",
        writeFence: { root: "/tmp", repo: "/tmp", scratch: "/tmp" },
        budget: stale,
        rearm: () => clock.arm(),
        role: "proof-reviewer",
        rows: [],
      },
      "prompt",
    );
  });
  assert.equal(delivered, expected, "the re-ask bound is recomputed when the child is called");
}

// The first fixer dispatch uses the same rule: the clamped value itself reaches the child.
async function fixerBound(minutes: number | undefined, own?: string): Promise<number | undefined> {
  const calls: Array<{ childBoundMs?: number }> = [];
  const cfg = defaultConfig();
  cfg.budgets.review = {
    turns: 0,
    tokens: 0,
    ...(minutes === undefined ? {} : { minutes }),
  };
  const row = await withEnv({ PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: own }, () =>
    direct(
      async (spec, opts) => {
        calls.push(opts as { childBoundMs?: number });
        return reviewer({}, "REVIEW: DONE")(spec);
      },
      { loadConfig: async () => cfg },
    ),
  );
  assert.equal(row.outcome?.kind, "done", "the fixer fixture completes its review");
  assert.equal(calls.length, 1, "the fixer was dispatched once");
  return calls[0]?.childBoundMs;
}
assert.equal(await fixerBound(undefined), undefined, "no budget and no role ceiling: no fixer wall");
assert.equal(await fixerBound(undefined, "1200000"), 1_200_000, "no armed budget: role ceiling survives");
assert.equal(await fixerBound(90, "1200000"), 1_200_000, "the role ceiling tightens a loose budget");
assert.equal(await fixerBound(4, "1200000"), 4 * 60_000, "a tighter seat budget wins");

console.log("✓ test-lean-guessed-walls-complete");
