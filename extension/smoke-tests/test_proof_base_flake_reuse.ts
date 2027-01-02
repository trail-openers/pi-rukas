#!/usr/bin/env bun
import assert from "node:assert/strict";
import { type Answer, FAILING_ID, gate } from "./lib/lean-direct-gate-harness.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const roster = "pytest -q --junitxml {report} {dir}";
const red: Answer = { code: 1, failing: [FAILING_ID], out: "FAILED tests.t::a" };
try {
  const r = await gate(
    {
      "roster@head": red,
      "roster@base": red,
      "full@head": red,
      "full@base": { code: 0, out: "green at the base" },
    },
    { verify: { roster, full: roster } },
  );
  assert(
    r.verify.verdict === "red" && r.runs.includes("full@base"),
    `a green base probe must remain a judgement instead of being replaced by a red roster base (${r.verify.verdict}: ${r.runs})`,
  );
} finally {
  cleanupRoots();
}
