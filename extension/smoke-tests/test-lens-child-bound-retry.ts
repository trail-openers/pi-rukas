#!/usr/bin/env bun
/** A lens retry reads the seat's live bound again instead of reusing the first arm. */
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mock } from "bun:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const actualProgress = await import(`${root}/lean/direct-progress.ts`);
const actualTaxonomy = await import(`${root}/work-driver-failure-taxonomy.ts`);
const bounds: Array<number | undefined> = [];
let left = 120_000;
mock.module(`${root}/lean/direct-progress.ts`, () => ({
  ...actualProgress,
  spawnWithDirectProgress: async (_progress: unknown, _spec: unknown, opts: { childBoundMs?: number }) => {
    bounds.push(opts.childBoundMs);
    if (bounds.length === 1) {
      left = 60_000;
      return {
        role: "code-review-specialist",
        ok: false,
        text: "",
        toolUses: [],
        ms: 1,
        exitCode: 1,
        killCause: "timeout",
      };
    }
    return {
      role: "code-review-specialist",
      ok: true,
      text: "",
      toolUses: [],
      ms: 1,
      exitCode: 0,
    };
  },
}));
mock.module(`${root}/work-driver-failure-taxonomy.ts`, () => ({
  ...actualTaxonomy,
  jitteredMs: () => 0,
}));

const { runLensChild } = await import(`${root}/lens-review-child.ts`);
const { BUNDLED_SKILL_DIR, LENS_ROSTER } = await import(`${root}/lens-roster.ts`);
const lens = LENS_ROSTER.find((entry) => entry.name === "SECURITY");
assert(lens !== undefined, "the security lens fixture exists");
const result = await runLensChild({
  lens,
  runId: "bound-retry",
  skillsDir: BUNDLED_SKILL_DIR,
  context: "",
  roster: [lens],
  opts: {
    diff: "diff",
    childBoundMs: 120_000,
    childBoundMsAt: () => left,
  },
  bumpBatch: () => undefined,
  statFn: async () => ({}),
});
assert.equal(result.ok, true, "the retry can finish");
assert.deepEqual(bounds, [120_000, 60_000], "each attempt gets the live seat bound");
console.log("✓ test-lens-child-bound-retry");
