#!/usr/bin/env bun
import assert from "node:assert/strict";
import { type Answer, FAILING_ID, gate } from "./lib/lean-direct-gate-harness.ts";
import { withEnv } from "./lib/env-scope.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const roster = "pytest -q --junitxml {report} {dir}";
const red: Answer = { code: 1, failing: [FAILING_ID], out: "FAILED tests.t::a" };
const answers = {
  "roster@head": red,
  "roster@base": red,
  "full@head": red,
  "full@base": { code: 0, out: "green at the base" },
} satisfies Partial<Record<"roster@head" | "roster@base" | "full@head" | "full@base", Answer>>;
const verify = { roster, full: roster };

try {
  const off = await withEnv({ PI_ENSEMBLE_LEAN_VERIFY_ROSTER_REUSE: "0" }, () =>
    gate(answers, { verify }),
  );
  assert.equal(off.verify.verdict, "red", "the control must retain the green-base judgement");
  assert(off.runs.includes("full@base"), "the control must probe the full tier at base");

  const actual = await gate(answers, { verify });
  assert.equal(
    actual.verify.verdict,
    "red",
    "a red roster base must not replace a green full-tier base probe",
  );
  assert(actual.runs.includes("full@base"), "the full-tier base probe must still run");
} finally {
  cleanupRoots();
}
