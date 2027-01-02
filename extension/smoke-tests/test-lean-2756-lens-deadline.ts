#!/usr/bin/env bun
/** #2756: a lens retry reads its bound at that attempt, not at round start. */
import { mock } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isolateLedger } from "./lib/review-ledger-test-helpers.ts";
import { withEnv } from "./lib/env-scope.ts";

isolateLedger();

const spawnBounds: Array<number | undefined> = [];
mock.module(new URL("../src/spawn.ts", import.meta.url).href, () => ({
  makeRunId: () => "run-2756-lens",
  spawnSpecialist: async (_spec: unknown, opts: { childBoundMs?: number }) => {
    spawnBounds.push(opts.childBoundMs);
    return {
      role: "code-review-specialist",
      ok: false,
      text: "",
      toolUses: [],
      ms: 1,
      exitCode: 1,
    };
  },
}));
const taxonomy = await import("../src/work-driver-failure-taxonomy.ts");
mock.module(new URL("../src/work-driver-failure-taxonomy.ts", import.meta.url).href, () => ({
  ...taxonomy,
  jitteredMs: () => 0,
}));

const { lensReviewChildOpts } = await import("../src/lens-review-child-opts.ts");
const { runLensChild } = await import("../src/lens-review-child.ts");
const { runLensReview } = await import("../src/lens-review.ts");
const { lensHostSlotStats, withLensModelSlot } = await import("../src/lens-model-slots.ts");

const root = mkdtempSync(path.join(os.tmpdir(), "lens-2756-"));
const skillsDir = path.join(root, "skills");
const skillDir = path.join(skillsDir, "code-review-security");
mkdirSync(skillDir, { recursive: true });
writeFileSync(
  path.join(skillDir, "SKILL.md"),
  "---\nname: code-review-security\nprecedence: 10\n---\nReview the diff.\n",
);

const bounds = [1_000, 2_000, 3_000, 4_000];
let reads = 0;
const result = await runLensChild({
  lens: { name: "SECURITY", skill: "code-review-security", precedence: 10 },
  runId: "run-2756-lens",
  skillsDir,
  context: "",
  roster: [],
  opts: {
    diff: "d",
    get childBoundMs() {
      return bounds[Math.min(reads++, bounds.length - 1)];
    },
  },
  bumpBatch: () => {},
});

const actual = spawnBounds.slice(-4);
const expected = bounds;
const pass = result.attempts === 4 && JSON.stringify(actual) === JSON.stringify(expected);
if (!pass) {
  console.error(`✗ lens retry bounds: got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
  process.exit(1);
}
console.log(`✓ each lens attempt reads the current bound (${JSON.stringify(actual)})`);

await withEnv(
  { PI_ENSEMBLE_SKILLS_DIR: skillsDir, PI_ENSEMBLE_LENS_CONCURRENCY: "1" },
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
    let queuedBound = 5_000;
    let queuedReads = 0;
    let observed: number | undefined;
    const running = runLensReview({
      diff: "d",
      cwd: process.cwd(),
      get childBoundMs() {
        queuedReads++;
        return queuedBound;
      },
      lensChildFn: async (args) => {
        observed = args.opts.childBoundMs;
        return {
          lens: args.lens.name,
          ok: true,
          ms: 1,
          startMs: Date.now(),
          findings: [],
          attempts: 1,
          blocked: false,
          summary: "reviewed",
        } as never;
      },
    });
    queuedBound = 6_000;
    for (let i = 0; i < 100 && lensHostSlotStats().queued === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    if (lensHostSlotStats().queued !== 1) throw new Error("the lens did not queue behind the slot");
    releaseHold();
    await holding;
    await running;
    if (observed !== 6_000) throw new Error(`queued lens got stale bound ${String(observed)}`);
    if (queuedReads !== 1)
      throw new Error(`queued lens read its bound ${queuedReads} times instead of once`);
    console.log("✓ a queued lens reads the bound once, when its attempt starts");
  },
);
const frozen = Object.freeze({ diff: "d", cwd: "/tmp", childBoundMs: 1_000 });
const copied = lensReviewChildOpts(frozen, { cwd: "/tmp/other" });
if (copied.cwd !== "/tmp/other" || copied.diff !== "d" || copied.childBoundMs !== 1_000) {
  throw new Error("frozen lens options could not be copied with overrides");
}
console.log("✓ frozen lens options accept child overrides");
rmSync(root, { recursive: true, force: true });
