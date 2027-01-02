#!/usr/bin/env bun
/** The ticket reviewers receive the smaller live ceiling, not a frozen round arm. */
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mock } from "bun:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const actualAdversarial = await import(`${root}/adversarial.ts`);
const actualTree = await import(`${root}/lean-direct-proof-review-tree.ts`);
const actualLens = await import(`${root}/lens-review.ts`);
const actualRoundCap = await import(`${root}/lens-round-cap.ts`);

let adversarialParams: Record<string, unknown> | undefined;
let lensParams: Record<string, unknown> | undefined;
mock.module(`${root}/adversarial.ts`, () => ({
  ...actualAdversarial,
  runAdversarialLoop: async (params: Record<string, unknown>) => {
    adversarialParams = params;
    return {
      role: "adversarial-review",
      ok: true,
      text: "VERDICT: APPROVED",
      toolUses: [],
      ms: 1,
      exitCode: 0,
      loopOutcome: "approved",
      adversarialRounds: [{ verdictParsed: true, status: "APPROVED" }],
    };
  },
}));
mock.module(`${root}/lean-direct-proof-review-tree.ts`, () => ({
  ...actualTree,
  openScratch: async () => true,
  closeScratch: () => undefined,
}));
mock.module(`${root}/lens-review.ts`, () => ({
  ...actualLens,
  runLensReview: async (params: Record<string, unknown>) => {
    lensParams = params;
    return {
      verdict: "APPROVED",
      lenses: [],
      findings: [],
      noReview: false,
      unrecorded: false,
      usage: {},
    };
  },
}));
mock.module(`${root}/lens-round-cap.ts`, () => ({
  ...actualRoundCap,
  admitLensRound: async () => ({ admitted: true, release: async () => undefined, key: "key" }),
}));

const { runTicketReviewRound } = await import(`${root}/lean-ticket-reviewers.ts`);
const realNow = Date.now;
let now = 1_000_000;
Date.now = () => now;
try {
  await runTicketReviewRound({
    repoRoot: "/tmp",
    ledgerCwd: "/tmp",
    issue: 1,
    exec: async () => ({ stdout: "", stderr: "" }),
    headless: false,
    base: "a".repeat(40),
    head: "b".repeat(40),
    branch: "feature/test",
    round: 1,
    criteria: "",
    context: "",
    childBoundMs: 120 * 60_000,
    deadlineMs: now + 30 * 60_000,
  } as never);
  assert.equal(
    adversarialParams?.childBoundMs,
    30 * 60_000,
    "the adversarial reviewer gets the earlier deadline, not the larger round arm",
  );
  assert.equal(
    lensParams?.childBoundMs,
    30 * 60_000,
    "the lens reviewer gets the earlier deadline, not the larger round arm",
  );
  const remaining = adversarialParams?.deadlineKillMs;
  assert.equal(typeof remaining, "function", "the live deadline reaches the adversarial loop");
  now += 60_000;
  assert.equal(
    (remaining as () => number)(),
    29 * 60_000,
    "the deadline is read again when the next child is called",
  );
  const lensRemaining = lensParams?.childBoundMsAt;
  assert.equal(typeof lensRemaining, "function", "the live deadline reaches the lens review");
  assert.equal(
    (lensRemaining as () => number)(),
    29 * 60_000,
    "the lens bound is read again for its next child",
  );
} finally {
  Date.now = realNow;
}

console.log("✓ test-lean-ticket-review-bounds");
