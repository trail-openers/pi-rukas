#!/usr/bin/env bun
import assert from "node:assert/strict";
import { enforceRequiredOutputs } from "../src/required-outputs-dispatch.ts";
import { checkRequiredOutputs } from "../src/required-outputs.ts";
import type { DispatchResult } from "../src/types.ts";

const result = (text: string, over: Partial<DispatchResult> = {}): DispatchResult => ({
  role: "developer",
  ok: true,
  text,
  toolUses: [],
  ms: 1,
  exitCode: 0,
  transcriptPath: "/tmp/review-required-output-cutoff-session",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
  ...over,
});
const missing = [
  "Task complete: required outputs delivered.",
  "## Other table",
  "not the declared item",
].join("\n");
const complete = [
  "Task complete: required outputs delivered.",
  "## Gate table",
  "smoke: 0",
].join("\n");
let calls = 0;
const recovered = await enforceRequiredOutputs(
  result(missing, { stopReason: "length" }),
  { role: "developer", prompt: "p", requiredOutputs: ["Gate table"] },
  {
    reask: async () => {
      calls++;
      return result(complete);
    },
  },
);
assert.equal(calls, 1, "a cut-off report with a missing declared item gets one same-session re-ask");
assert.equal(recovered.requiredOutputs?.status, "complete");

const prepopulated = result(missing, { stopReason: "length" });
prepopulated.requiredOutputs = checkRequiredOutputs(prepopulated, ["Gate table"]);
calls = 0;
const prepopulatedRecovered = await enforceRequiredOutputs(
  prepopulated,
  { role: "developer", prompt: "p", requiredOutputs: ["Gate table"] },
  {
    reask: async () => {
      calls++;
      return result(complete);
    },
  },
);
assert.equal(calls, 1, "a pre-populated cut-off report still gets its first re-ask");
assert.equal(prepopulatedRecovered.requiredOutputs?.status, "complete");

calls = 0;
const secondMiss = await enforceRequiredOutputs(
  result(missing, { stopReason: "length" }),
  { role: "developer", prompt: "p", requiredOutputs: ["Gate table"] },
  {
    reask: async () => {
      calls++;
      return result(missing, { stopReason: "length" });
    },
  },
);
assert.equal(calls, 1, "a second cut-off miss is reported without another retry");
assert.equal(secondMiss.requiredOutputs?.status, "truncated");
assert.equal(secondMiss.requiredOutputs?.reasked, true);
assert.equal(secondMiss.ok, false);
