#!/usr/bin/env bun
/** The real adversarial loop carries a reviewer ref-mutation event to its caller. */

import { mock } from "bun:test";
import assert from "node:assert";
import type { DispatchResult, GateIntegrityEvent } from "../src/types.ts";

const event: GateIntegrityEvent = {
  kind: "reviewer-ref-mutation",
  command: "git commit -m probe",
  subcommand: "commit",
  reason: "reviewer roles may not move git refs",
  at: 123,
};

const reviewerResults: DispatchResult[] = [];
mock.module(new URL("../src/spawn.ts", import.meta.url).href, () => ({
  makeRunId: () => "run-2734-loop",
  spawnSpecialist: async (spec: { role: string }): Promise<DispatchResult> =>
    reviewerResults.shift() ?? {
      role: spec.role,
      ok: true,
      text: "VERDICT: APPROVED\n\nlooks good",
      toolUses: [],
      ms: 1,
      exitCode: 0,
      gateIntegrityEvents: [event],
    },
}));

const deck = await import("../src/dispatch-deck.ts");
mock.module(new URL("../src/dispatch-deck.ts", import.meta.url).href, () => ({
  ...deck,
  startEntry: () => {},
  updateEntry: () => {},
  clearEntry: () => {},
  startBatchEntry: () => {},
  updateBatchProgress: () => {},
  clearBatchEntry: () => {},
}));
const registry = await import("../src/async-jobs-registry.ts");
mock.module(new URL("../src/async-jobs-registry.ts", import.meta.url).href, () => ({
  ...registry,
  childHandles: new Map(),
  registerChildHandle: () => {},
  setOrchestratorActiveChild: () => {},
  markOrchestrator: () => {},
}));
const ledger = await import("../src/adversarial-ledger.ts");
const writes: DispatchResult[] = [];
mock.module(new URL("../src/adversarial-ledger.ts", import.meta.url).href, () => ({
  ...ledger,
  writeAdversarialLedgerEntry: (result: DispatchResult) => {
    writes.push(result);
  },
}));

const { runAdversarialLoop } = await import("../src/adversarial.ts");
const { adversarialPassed } = await import("../src/review-ledger.ts");
const result = await runAdversarialLoop(
  {
    diff: "diff --git a/a.ts b/a.ts\n+hello",
    context: "integrity propagation",
    workCwd: process.cwd(),
    reportOnly: true,
    reportVerdict: "routed",
    commentExecFn: async () => ({ stdout: "" }),
  },
  new AbortController().signal,
  "job-2734-loop",
);

assert.equal(result.loopOutcome, "approved", "the review verdict remains a verdict");
assert.deepEqual(result.gateIntegrityEvents, [event], "the dispatch result carries the event");
assert.equal(writes.length, 1, "the loop wrote one ledger result");
assert.deepEqual(
  writes[0]?.gateIntegrityEvents,
  [event],
  "the ledger input carries the same event",
);
assert.equal(adversarialPassed(result), false, "the event cannot be a passing review");
assert.notEqual(result.loopOutcome, "infra-failure", "the event does not become an infra failure");
assert.notEqual(result.loopOutcome, "rejected", "the event does not become a rejection");
const { formatSingleReport } = await import("../src/async-jobs-report.ts");
const report = formatSingleReport("job-2734-loop", "review", result);
assert.ok(report.includes("GATE INTEGRITY:"), "the async report names the integrity event");
assert.ok(report.includes("git commit -m probe"), "the report retains the offending command");

reviewerResults.push({
  role: "adversarial-developer",
  ok: false,
  text: "",
  toolUses: [],
  ms: 1,
  exitCode: 1,
  killCause: "child-bound",
  gateIntegrityEvents: [event],
});
const infra = await runAdversarialLoop(
  {
    diff: "diff --git a/a.ts b/a.ts\n+hello",
    context: "integrity infra propagation",
    workCwd: process.cwd(),
    reportOnly: true,
    reportVerdict: "routed",
    commentExecFn: async () => ({ stdout: "" }),
  },
  new AbortController().signal,
  "job-2734-loop-infra",
);
assert.equal(infra.loopOutcome, "infra-failure");
assert.deepEqual(infra.gateIntegrityEvents, [event], "infra-failure retains the independent event");
assert.ok(infra.text.includes("NOT a review rejection"));
assert.deepEqual(
  writes[1]?.gateIntegrityEvents,
  [event],
  "the infra ledger input retains the event",
);

reviewerResults.push({
  role: "adversarial-developer",
  ok: true,
  text: "VERDICT: CRITICAL_ISSUES_FOUND\n\nblocking",
  toolUses: [],
  ms: 1,
  exitCode: 0,
  gateIntegrityEvents: [event],
});
const rejected = await runAdversarialLoop(
  {
    diff: "diff --git a/a.ts b/a.ts\n+hello",
    context: "integrity rejection propagation",
    workCwd: process.cwd(),
    reportOnly: true,
    reportVerdict: "terminal",
    commentExecFn: async () => ({ stdout: "" }),
  },
  new AbortController().signal,
  "job-2734-loop-rejected",
);
assert.equal(rejected.loopOutcome, "rejected");
assert.deepEqual(rejected.gateIntegrityEvents, [event], "rejection retains the independent event");
assert.notEqual(rejected.loopOutcome, "infra-failure");
console.log("reviewer ref-move loop integrity (#2734): all groups passed");
