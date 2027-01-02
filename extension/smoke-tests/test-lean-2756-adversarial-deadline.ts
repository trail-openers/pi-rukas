#!/usr/bin/env bun
/** #2756: an infrastructure resend reads the reviewer bound at resend time. */
import { mock } from "bun:test";
import { isolateLedger } from "./lib/review-ledger-test-helpers.ts";

isolateLedger();

const spawnBounds: Array<number | undefined> = [];
let bound = 1_000;
let boundReads = 0;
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

mock.module(new URL("../src/spawn.ts", import.meta.url).href, () => ({
  makeRunId: () => "run-2756-adversarial",
  spawnSpecialist: async (_spec: unknown, opts: { childBoundMs?: number }) => {
    spawnBounds.push(opts.childBoundMs);
    bound = 2_000;
    return outcomes.shift() ?? success;
  },
}));
const deck = await import("../src/dispatch-deck.ts");
mock.module(new URL("../src/dispatch-deck.ts", import.meta.url).href, () => ({
  ...deck,
  startEntry: () => {},
  updateEntry: () => {},
  clearEntry: () => {},
}));
const registry = await import("../src/async-jobs-registry.ts");
mock.module(new URL("../src/async-jobs-registry.ts", import.meta.url).href, () => ({
  ...registry,
  childHandles: new Map(),
  registerChildHandle: () => {},
}));

const { makeRunPhase } = await import("../src/adversarial-phase.ts");
const { runPhaseOptions } = await import("../src/adversarial-phase-opts.ts");
const { runPhaseWithInfraRetry } = await import("../src/adversarial-retry.ts");
const signal = new AbortController().signal;
const params = {
  get childBoundMs() {
    boundReads++;
    return bound;
  },
} as never;
const phase = makeRunPhase(runPhaseOptions(params, "run-2756", signal, "job-2756"));
const result = await runPhaseWithInfraRetry("adversarial-developer", "round1", "prompt", undefined, {
  runPhase: phase,
  accumulate: () => {},
  signal,
});

const pass =
  result.ok === true &&
  JSON.stringify(spawnBounds) === JSON.stringify([1_000, 2_000]);
if (!pass) {
  console.error(`✗ adversarial resend bounds: got ${JSON.stringify(spawnBounds)}`);
  process.exit(1);
}
console.log(`✓ infrastructure resend reads the current bound (${JSON.stringify(spawnBounds)})`);

const readsBeforeFix = boundReads;
const fix = await phase("developer", "fix", "prompt", undefined);
if (fix.ok !== true || boundReads !== readsBeforeFix) {
  console.error(`✗ fix dispatch read reviewer bound ${boundReads - readsBeforeFix} time(s)`);
  process.exit(1);
}
console.log("✓ a fix dispatch does not read the reviewer bound");
