import assert from "node:assert/strict";
import { mock } from "bun:test";
import { isolateLedger } from "../extension/smoke-tests/lib/review-ledger-test-helpers.ts";

isolateLedger();

const realNow = Date.now;
let now = 1_700_000_000_000;
Date.now = () => now;
const deadlineMs = now + 1_000;
const spawnBounds: Array<number | undefined> = [];
const failure = {
  role: "adversarial-developer",
  ok: false,
  text: "",
  toolUses: [],
  ms: 1,
  exitCode: 1,
} as const;
const success = { ...failure, ok: true, text: "VERDICT: APPROVED", exitCode: 0 } as const;
const outcomes = [failure, success];

mock.module(new URL("../extension/src/spawn.ts", import.meta.url).href, () => ({
  makeRunId: () => "run-2756-expired-retry",
  spawnSpecialist: async (_spec: unknown, opts: { childBoundMs?: number }) => {
    spawnBounds.push(opts.childBoundMs);
    if (spawnBounds.length === 1) now += 1_000;
    return outcomes.shift() ?? success;
  },
}));
const deck = await import("../extension/src/dispatch-deck.ts");
mock.module(new URL("../extension/src/dispatch-deck.ts", import.meta.url).href, () => ({
  ...deck,
  startEntry: () => {},
  updateEntry: () => {},
  clearEntry: () => {},
}));
const registry = await import("../extension/src/async-jobs-registry.ts");
mock.module(new URL("../extension/src/async-jobs-registry.ts", import.meta.url).href, () => ({
  ...registry,
  childHandles: new Map(),
  registerChildHandle: () => {},
}));

try {
  const { makeRunPhase } = await import("../extension/src/adversarial-phase.ts");
  const { runPhaseOptions } = await import("../extension/src/adversarial-phase-opts.ts");
  const { runPhaseWithInfraRetry } = await import("../extension/src/adversarial-retry.ts");
  const signal = new AbortController().signal;
  const params = {
    get childBoundMs() {
      return Math.floor(deadlineMs - now);
    },
  } as never;
  const phase = makeRunPhase(runPhaseOptions(params, "run-2756", signal, "job-2756"));
  const result = await runPhaseWithInfraRetry("adversarial-developer", "round1", "prompt", undefined, {
    runPhase: phase,
    accumulate: () => {},
    signal,
  });

  assert.equal(
    result.ok,
    false,
    `a retry started after its deadline must not return a successful review: ${JSON.stringify({ result, spawnBounds })}`,
  );
  console.log(`late retry did not approve the review: ${JSON.stringify(spawnBounds)}`);
} finally {
  Date.now = realNow;
}
