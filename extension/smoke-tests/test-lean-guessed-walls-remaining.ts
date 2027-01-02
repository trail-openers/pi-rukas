#!/usr/bin/env bun
/** Remaining review-child walls and the bounds delivered at the call instant. */
import assert from "node:assert/strict";
import { adversarialPhaseBudgetMs, runPhaseWithInfraRetry } from "../src/adversarial-retry.ts";
import type { VerdictReaskFn } from "../src/adversarial-verdict-reask-child.ts";
import { reaskRoundOnce } from "../src/adversarial-verdict-reask.ts";
import { dispatchChild } from "../src/merge-check/child.ts";
import type { ChildSeams } from "../src/merge-check/child.ts";
import type { DispatchResult } from "../src/types.ts";
import { withEnv } from "./lib/env-scope.ts";

const OLD_WALL_MS = 31 * 60_000;

/** Drive the merge-check session with a clock past its former 20/30-minute walls. */
async function mergeBounds() {
  let initial: number | undefined;
  let continued: number | undefined;
  const spawn: NonNullable<ChildSeams["spawn"]> = async (_spec, opts) => {
    initial = opts.childBoundMs;
    if (opts.childBoundMs !== undefined && OLD_WALL_MS > opts.childBoundMs)
      return {
        role: "developer",
        ok: false,
        text: "",
        toolUses: [],
        ms: OLD_WALL_MS,
        exitCode: null,
        killCause: "child-bound",
      };
    return {
      role: "developer",
      ok: true,
      text: "RUN: NONE | no changed line can run",
      toolUses: [],
      ms: 1,
      exitCode: 0,
      transcriptPath: "session",
    };
  };
  const continueSession: NonNullable<ChildSeams["continueSession"]> = async (args) => {
    continued = args.boundMs;
    if (args.boundMs !== undefined && OLD_WALL_MS > args.boundMs)
      return { ok: false, reason: "timeout" };
    return { ok: true, text: "RUN: NONE | no changed line can run" };
  };
  const session = await dispatchChild("prompt", "/tmp", "/tmp", { spawn, continueSession });
  const answer = await session.continue("next");
  session.close();
  return { initial, continued, result: session.result, answer };
}

await withEnv({ PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: undefined }, async () => {
  const row = await mergeBounds();
  assert.equal(row.initial, undefined, "merge-check fixer: no 20-minute default");
  assert.equal(row.continued, undefined, "merge-check continuation: no 30-minute default");
  assert.equal(row.result.ok, true, "a fixer past the old wall is not killed by it");
  assert.equal(row.answer.ok, true, "a continuation past the old wall is not killed by it");
});

await withEnv({ PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: "250000" }, async () => {
  let session: Awaited<ReturnType<typeof dispatchChild>> | undefined;
  let continued: number | undefined;
  const spawn: NonNullable<ChildSeams["spawn"]> = async (_spec, opts) => {
    assert.equal(opts.childBoundMs, 250_000, "the explicit fixer bound reaches the spawn");
    return {
      role: "developer",
      ok: true,
      text: "RUN: NONE | no changed line can run",
      toolUses: [],
      ms: 1,
      exitCode: 0,
      transcriptPath: "session",
    };
  };
  const continueSession: NonNullable<ChildSeams["continueSession"]> = async (args) => {
    continued = args.boundMs;
    return { ok: true, text: "RUN: NONE | no changed line can run" };
  };
  session = await dispatchChild("prompt", "/tmp", "/tmp", { spawn, continueSession });
  await withEnv({ PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: "350000" }, async () => {
    await session?.continue("next");
  });
  session.close();
  assert.equal(continued, 350_000, "the continuation reads the operator bound at its call instant");
});

const reviewer = {
  role: "adversarial-developer",
  ok: true,
  text: "unreadable",
  toolUses: [],
  ms: 1,
  exitCode: 0,
  transcriptPath: "session",
} as DispatchResult;
const tally = { accumulateUsageOnly: () => undefined };

/** A re-ask whose answer would be lost at the former five-minute wall. */
async function verdictAsk(
  env: Record<string, string | undefined>,
  deadlineLeft?: number,
) {
  const calls: Array<{ boundMs?: number }> = [];
  const reask: VerdictReaskFn = async (args) => {
    calls.push(args);
    if (args.boundMs !== undefined && 6 * 60_000 > args.boundMs)
      return { ok: false, reason: "timeout" };
    return { ok: true, text: "VERDICT: APPROVED" };
  };
  const result = await withEnv(env, () =>
    reaskRoundOnce(reviewer, 1, tally, {
      verdictReask: reask,
      ...(deadlineLeft === undefined ? {} : { deadlineKillMs: () => deadlineLeft }),
    }),
  );
  return { calls, result };
}

await withEnv({ PI_ENSEMBLE_ADVERSARIAL_VERDICT_REASK: "1" }, async () => {
  const row = await verdictAsk({ PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: undefined });
  assert.equal(row.calls[0]?.boundMs, undefined, "verdict re-ask: no five-minute default");
  assert.equal(row.result?.recovered !== undefined, true, "a re-ask past the old wall answers");
});

{
  const row = await verdictAsk(
    { PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: "200000", PI_ENSEMBLE_ADVERSARIAL_VERDICT_REASK: "1" },
    240_000,
  );
  assert.equal(row.calls[0]?.boundMs, 200_000, "the role ceiling, not the old constant, wins");
}
{
  const row = await verdictAsk(
    { PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: "400000", PI_ENSEMBLE_ADVERSARIAL_VERDICT_REASK: "1" },
    210_000,
  );
  assert.equal(row.calls[0]?.boundMs, 210_000, "the live deadline clamp reaches the ask");
}
{
  let calls = 0;
  const reask: VerdictReaskFn = async () => {
    calls++;
    return { ok: true, text: "VERDICT: APPROVED" };
  };
  const result = await withEnv(
    { PI_ENSEMBLE_ADVERSARIAL_VERDICT_REASK: "1", PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: "400000" },
    () => reaskRoundOnce(reviewer, 1, tally, { verdictReask: reask, deadlineKillMs: () => 0 }),
  );
  assert.equal(calls, 0, "an expired deadline does not spawn a zero-bound child");
  assert.equal(result?.failure, "timeout", "the expired deadline is reported, not hidden");
}

// The retry phase has no shipped 30-minute wall either; an explicit budget still stops it.
{
  const realNow = Date.now;
  let now = 0;
  Date.now = () => now;
  try {
    let calls = 0;
    const result = await withEnv({ PI_ENSEMBLE_ADVERSARIAL_PHASE_BUDGET_MS: undefined }, () =>
      runPhaseWithInfraRetry("developer", "tag", "prompt", undefined, {
        runPhase: async () => {
          calls++;
          if (calls === 1) now += 31 * 60_000;
          return {
            role: "developer",
            ok: calls > 1,
            text: calls > 1 ? "done" : "provider failed",
            toolUses: [],
            ms: 1,
            exitCode: calls > 1 ? 0 : 1,
          } as DispatchResult;
        },
        accumulate: () => undefined,
        signal: new AbortController().signal,
        classify: ((r: DispatchResult) =>
          r.ok
            ? { cause: "success", shouldRetry: false, maxRetries: 0 }
            : { cause: "provider-severed", shouldRetry: true, maxRetries: 1 }) as never,
      }),
    );
    assert.equal(calls, 2, "a retry phase past the old 30-minute budget still retries");
    assert.equal(result.ok, true, "the later successful attempt is returned");
    assert.equal(adversarialPhaseBudgetMs(), undefined, "the phase budget is absent by default");
  } finally {
    Date.now = realNow;
  }
}
await withEnv({ PI_ENSEMBLE_ADVERSARIAL_PHASE_BUDGET_MS: "1000" }, async () => {
  assert.equal(adversarialPhaseBudgetMs(), 1000, "an explicit phase budget remains");
});

console.log("✓ test-lean-guessed-walls-remaining");
