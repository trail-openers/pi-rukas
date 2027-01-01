#!/usr/bin/env bun
import assert from "node:assert/strict";
import { gate } from "./lib/lean-direct-gate-harness.ts";

const r = await gate(
  {},
  {
    verify: { fast: "typecheck" },
    baseVerify: [{ code: 1, out: "typecheck: base failure" }, {}],
  },
);
assert.equal(
  r.prompts.length,
  0,
  `a red base fast tier must hand back before the developer is dispatched (got ${r.prompts.length} prompts)`,
);
assert.match(
  String(r.outcome.reason),
  /\[baseline-red\]/,
  `the hand-off must name the baseline-red cause (got ${String(r.outcome.reason)})`,
);
console.log("✓ single red base parks the direct step");
