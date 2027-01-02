#!/usr/bin/env bun
import assert from "node:assert/strict";
import { keepBoundEndFindings } from "../src/lean-direct-proof-review-bound-end.ts";

const filed = Array.from(
  { length: 12 },
  (_, i) =>
    `FINDING: HIGH | proof-checks/f${i}.sh | sh proof-checks/f${i}.sh | finding number ${i}`,
).join("\n");
const kept = await keepBoundEndFindings(
  { exec: async () => undefined } as never,
  {
    scratch: process.cwd(),
    head: "a".repeat(40),
    base: "b".repeat(40),
    preserveRows: true,
    result: {
      role: "developer",
      ok: false,
      text: filed,
      toolUses: [],
      boundedPartial: {
        bound: "token-budget",
        turns: 1,
        tokens: 1001,
        budgetTokens: 1000,
      },
    },
  },
);
assert.equal(kept.total, 12, "every filed finding must be counted at the budget stop");
assert.equal(kept.rows.length, 12, "AC2 requires every filed finding to be kept");
assert.ok(kept.rows.some((row) => row.includes("finding number 11")), "the last filed finding must survive");
console.log("AC2 keeps all findings");
