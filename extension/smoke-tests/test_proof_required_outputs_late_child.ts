#!/usr/bin/env bun
import assert from "node:assert/strict";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { SOURCE_WRITE } from "./lib/lean-direct-rows.ts";

const complete = [
  "Task complete: required outputs delivered.",
  "## Gate table",
  "smoke: 0",
].join("\n");
const missing = [
  "Task complete: required outputs delivered.",
  "## Other table",
  "not the declared item",
].join("\n");

const run = await runDirectCase({
  requiredOutputs: ["Gate table"],
  turns: [
    { writes: SOURCE_WRITE, text: complete },
    { text: complete },
    { writes: { "src/backoff.ts": "export const backoff = (n: number) => n;\n" }, text: missing },
  ],
  ticketReview: async (request) =>
    request.round === 1
      ? { complete: true, findings: ["please fix the change"], rows: [] }
      : { complete: true, findings: [], rows: [] },
});
try {
  const steps = run.stateFile.steps as Array<{ state: string; outcome?: Record<string, unknown> }>;
  const direct = steps.find((step) => step.state === "direct")?.outcome;
  assert.equal(direct?.kind, "fell-through", "a later developer report missing a declared item must refuse the direct step");
  assert.deepEqual(direct?.missingRequiredOutputs, ["Gate table"]);
} finally {
  run.repository.dispose();
}
