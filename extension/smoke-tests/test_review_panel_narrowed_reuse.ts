#!/usr/bin/env bun
import assert from "node:assert/strict";
import { type Answer, FAILING_ID, gate } from "./lib/lean-direct-gate-harness.ts";
import { withEnv } from "./lib/env-scope.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const roster = "pytest -q -p no:cacheprovider --junitxml {report} {dir}";
const full = "pytest -q -p no:cacheprovider tests";
const red: Answer = { code: 1, failing: [FAILING_ID], out: "FAILED tests.t::a" };
const answers = {
  "roster@head": red,
  "roster@base": red,
  "full@head": red,
  "full@base": red,
} satisfies Partial<Record<"roster@head" | "roster@base" | "full@head" | "full@base", Answer>>;
const verify = { roster, full, test: "pytest -q {file}" };

try {
  const off = await withEnv({ PI_ENSEMBLE_LEAN_VERIFY_ROSTER_REUSE: "0" }, () =>
    gate(answers, { verify }),
  );
  assert.equal(off.verify.verdict, "green", "the four-run control must keep its verdict");
  assert(off.runs.includes("full@head") && off.runs.includes("full@base"));

  let clock = 1_700_000_000_000;
  const started = clock;
  const actual = await gate(answers, {
    verify,
    now: () => clock,
    onSuite: (leg) => {
      if (leg !== "fast@head" && leg !== "fast@base") clock += 500_000;
    },
  });
  assert.equal(actual.verify.verdict, off.verify.verdict, "reuse must preserve the verdict");
  assert(
    !actual.runs.includes("full@"),
    `the narrowed panel tier must reuse the whole-tree roster pair (${actual.runs})`,
  );
  assert.equal(clock - started, 1_000_000, "the panel row must cost two suite runs");
  assert.equal(
    (actual.reloaded as { runReasons?: string[] }).runReasons?.length,
    3,
    "each reused or skipped run must have a named reason",
  );
} finally {
  cleanupRoots();
}
