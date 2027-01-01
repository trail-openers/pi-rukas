#!/usr/bin/env bun
import assert from "node:assert/strict";
import { dispatchReportDone } from "../src/dispatch-report-done.ts";
import { checkRequiredOutputs } from "../src/required-outputs.ts";
import type { DispatchResult } from "../src/types.ts";

const declaration = ["Gate table"];
const result = {
  role: "developer",
  ok: true,
  text: "## Gate table\n| smoke | all tests pass |",
  toolUses: [],
  ms: 1,
  exitCode: 0,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
} as DispatchResult;
const report = checkRequiredOutputs(result, declaration);
assert(report !== undefined);
result.requiredOutputs = report;
assert.equal(
  report.status,
  "truncated",
  "a gate result inside a required section is not a completion summary",
);
assert.equal(dispatchReportDone(result), false, "a cut-off report must not be done");
