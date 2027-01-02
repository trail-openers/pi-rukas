#!/usr/bin/env bun
/** #2756: a queued, retried lens gets the production round's remaining bound. */
import { mock } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isolateLedger } from "./lib/review-ledger-test-helpers.ts";
import { withEnv } from "./lib/env-scope.ts";

isolateLedger();

const root = mkdtempSync(path.join(os.tmpdir(), "lens-2756-production-"));
const skillsDir = path.join(root, "skills");
const skillDir = path.join(skillsDir, "code-review-security");
mkdirSync(skillDir, { recursive: true });
writeFileSync(
  path.join(skillDir, "SKILL.md"),
  "---\nname: code-review-security\nprecedence: 10\n---\nReview the diff.\n",
);

const realNow = Date.now;
let now = 1_700_000_000_000;
Date.now = () => now;
const spawnBounds: Array<number | undefined> = [];
let spawnCount = 0;
const failure = {
  role: "code-review-specialist",
  ok: false,
  text: "",
  toolUses: [],
  ms: 1,
  exitCode: 1,
} as const;
const success = { ...failure, ok: true, text: "reviewed", exitCode: 0 } as const;

mock.module(new URL("../src/spawn.ts", import.meta.url).href, () => ({
  makeRunId: () => "run-2756-production-lens",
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
const taxonomy = await import("../src/work-driver-failure-taxonomy.ts");
mock.module(new URL("../src/work-driver-failure-taxonomy.ts", import.meta.url).href, () => ({
  ...taxonomy,
  jitteredMs: () => 0,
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
    key: "production-lens",
  }),
}));
const diff = await import("../src/review-diff.ts");
mock.module(new URL("../src/review-diff.ts", import.meta.url).href, () => ({
  ...diff,
  computeRangeDiff: async () => ({ ok: true as const, diff: "diff --git a/a.ts b/a.ts" }),
}));
const lensFinish = await import("../src/lens-review-finish.ts");
mock.module(new URL("../src/lens-review-finish.ts", import.meta.url).href, () => ({
  ...lensFinish,
  finishLensReview: async (summary: never) => ({
    summary,
    ledgerWrite: Promise.resolve({ recorded: true } as never),
  }),
}));
const roster = await import("../src/lens-roster.ts");
const buildRoster = roster.buildExpectedRoster;
mock.module(new URL("../src/lens-roster.ts", import.meta.url).href, () => ({
  ...roster,
  buildExpectedRoster: (dir: string) =>
    buildRoster(dir).filter((entry) => entry.name === "SECURITY" && entry.error === undefined),
}));
mock.module(new URL("../src/adversarial.ts", import.meta.url).href, () => ({
  runAdversarialLoop: async () =>
    ({
      role: "adversarial-loop",
      ok: true,
      text: "VERDICT: APPROVED",
      toolUses: [],
      ms: 1,
      exitCode: 0,
      loopOutcome: "ok",
      adversarialRounds: [{ verdictParsed: true }],
    }) as never,
}));

const { runTicketReviewRound } = await import("../src/lean-ticket-reviewers.ts");
const { lensHostSlotStats, withLensModelSlot } = await import("../src/lens-model-slots.ts");
let exitCode = 0;
try {
  await withEnv(
    {
      PI_ENSEMBLE_SKILLS_DIR: skillsDir,
      PI_ENSEMBLE_LENS_CONCURRENCY: "1",
      PI_ENSEMBLE_COMMENT_RETENTION: "0",
    },
    async () => {
      let releaseHold!: () => void;
      let markHeld!: () => void;
      const held = new Promise<void>((resolve) => {
        markHeld = resolve;
      });
      const release = new Promise<void>((resolve) => {
        releaseHold = resolve;
      });
      const holding = withLensModelSlot("SECURITY", async () => {
        markHeld();
        await release;
      });
      await held;
      const running = runTicketReviewRound({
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
        context: "production lens bound",
        childBoundMs: 200_000,
      });
      try {
        for (let i = 0; i < 100 && lensHostSlotStats().queued === 0; i++) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        if (lensHostSlotStats().queued !== 1) {
          const result = await running;
          throw new Error(`the lens did not queue: ${String(result.why)} ${JSON.stringify(spawnBounds)}`);
        }
        now += 90_000;
        releaseHold();
        await holding;
        const result = await running;
        if (!result.complete) {
          console.error(`✗ production lens review did not complete: ${String(result.why)}`);
          exitCode = 1;
        }
        if (JSON.stringify(spawnBounds) !== JSON.stringify([110_000, 20_000])) {
          console.error(`✗ production lens bounds: got ${JSON.stringify(spawnBounds)}`);
          exitCode = 1;
        } else {
          console.log(`✓ queued and retried lens reads the remaining bound (${JSON.stringify(spawnBounds)})`);
        }
      } finally {
        releaseHold();
        await holding;
        await running.catch(() => undefined);
      }
    },
  );
} finally {
  Date.now = realNow;
  rmSync(root, { recursive: true, force: true });
}
process.exit(exitCode);
