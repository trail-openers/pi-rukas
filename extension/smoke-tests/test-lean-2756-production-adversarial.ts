#!/usr/bin/env bun
/** #2756: the production ticket reviewer keeps its bound live across an infra resend. */
import { mock } from "bun:test";
import { isolateLedger } from "./lib/review-ledger-test-helpers.ts";
import { withEnv } from "./lib/env-scope.ts";

isolateLedger();

const realNow = Date.now;
let now = 1_700_000_000_000;
Date.now = () => now;
const spawnBounds: Array<number | undefined> = [];
let spawnCount = 0;
const failure = {
  role: "adversarial-developer",
  ok: false,
  text: "",
  toolUses: [],
  ms: 1,
  exitCode: 1,
} as const;
const success = {
  ...failure,
  ok: true,
  text: "VERDICT: APPROVED",
  exitCode: 0,
} as const;

mock.module(new URL("../src/spawn.ts", import.meta.url).href, () => ({
  makeRunId: () => "run-2756-production-adversarial",
  spawnSpecialist: async (_spec: unknown, opts: { childBoundMs?: number }) => {
    spawnBounds.push(opts.childBoundMs);
    spawnCount++;
    if (spawnCount === 1) {
      now += 90_000;
      return failure;
    }
    return success;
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
const ledger = await import("../src/adversarial-ledger.ts");
mock.module(new URL("../src/adversarial-ledger.ts", import.meta.url).href, () => ({
  ...ledger,
  writeAdversarialLedgerEntry: () => undefined,
}));
const tree = await import("../src/lean-direct-proof-review-tree.ts");
mock.module(new URL("../src/lean-direct-proof-review-tree.ts", import.meta.url).href, () => ({
  ...tree,
  openScratch: async () => true,
  closeScratch: () => {},
}));
const cap = await import("../src/lens-round-cap.ts");
mock.module(new URL("../src/lens-round-cap.ts", import.meta.url).href, () => ({
  ...cap,
  admitLensRound: async () => ({
    admitted: true,
    release: async () => undefined,
    key: "production-adversarial",
  }),
}));
const diff = await import("../src/review-diff.ts");
mock.module(new URL("../src/review-diff.ts", import.meta.url).href, () => ({
  ...diff,
  computeRangeDiff: async () => ({ ok: true as const, diff: "diff --git a/a.ts b/a.ts" }),
}));
mock.module(new URL("../src/lens-review.ts", import.meta.url).href, () => ({
  runLensReview: async (opts: {
    onLedgerWrite?: (write: Promise<{ recorded: boolean }>) => void;
  }) => {
    opts.onLedgerWrite?.(Promise.resolve({ recorded: true }));
    return {
      verdict: "APPROVED",
      lenses: [],
      findings: [],
      noReview: false,
      unrecorded: false,
    } as never;
  },
}));

const { runTicketReviewRound } = await import("../src/lean-ticket-reviewers.ts");
let exitCode = 0;
try {
  await withEnv(
    { PI_ENSEMBLE_COMMENT_RETENTION: "0", PI_ENSEMBLE_ADVERSARIAL_BOUND_MS: undefined },
    async () => {
      const result = await runTicketReviewRound({
        repoRoot: process.cwd(),
        ledgerCwd: process.cwd(),
        issue: 2756,
        exec: async () => ({ stdout: "", stderr: "" }),
        headless: false,
        base: "a".repeat(40),
        head: "b".repeat(40),
        branch: "lean/issue-2756",
        round: 1,
        criteria: "",
        context: "production bound",
        childBoundMs: 100_000,
      });
      if (!result.complete) {
        console.error(`✗ production review did not complete: ${String(result.why)}`);
        exitCode = 1;
      }
      if (JSON.stringify(spawnBounds) !== JSON.stringify([100_000, 10_000])) {
        console.error(`✗ production resend bounds: got ${JSON.stringify(spawnBounds)}`);
        exitCode = 1;
      } else {
        console.log(`✓ production resend reads the remaining bound (${JSON.stringify(spawnBounds)})`);
      }
    },
  );
} finally {
  Date.now = realNow;
}
process.exit(exitCode);
