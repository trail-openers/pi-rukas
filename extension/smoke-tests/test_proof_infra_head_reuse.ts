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
      "full@head": { killed: true },
      "full@base": red,
    },
    { verify: { roster, full: roster } },
  );
  assert(
    r.verify.verdict === "unknown" && r.runs.includes("full@head"),
    `an unobserved tier invocation must stay unknown instead of being replaced by roster evidence (${r.verify.verdict}: ${r.runs})`,
  );
} finally {
  cleanupRoots();
}
