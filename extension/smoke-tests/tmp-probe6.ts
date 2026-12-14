import { existsSync } from "node:fs";
import { boundClause } from "../src/lean-direct-proof-bound.ts";
console.log("BC", boundClause({ role: "developer", ok: false, text: "x", toolUses: [], ms: 5, exitCode: null, killCause: "inactivity", killBudgetMs: 300, usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 10 }, boundedPartial: { bound: "inactivity", turns: 338, tokens: 12345678, budgetMs: 300 } }));
