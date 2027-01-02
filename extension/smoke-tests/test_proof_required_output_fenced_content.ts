#!/usr/bin/env bun
import assert from "node:assert/strict";
import { clearJobsForTesting, startJob } from "../src/async-jobs.ts";
import type { DispatchResult } from "../src/types.ts";

const pi = { sendUserMessage: () => {} } as unknown as Parameters<typeof startJob>[0];
const report = [
  "Task complete",
  "",
  "## Gate table",
  "```text",
  "| gate | exit |",
  "| smoke | 0 |",
  "```",
  "",
  "Task complete: required outputs delivered.",
].join("\n");
const original: DispatchResult = {
  role: "developer",
  ok: true,
  text: report,
  toolUses: [],
  ms: 1,
  exitCode: 0,
};

try {
  const handle = startJob(pi, {
    label: "developer",
    role: "developer",
    ownerKind: "driver",
    requiredOutputs: ["Gate table"],
    work: async () => original,
  } as unknown as Parameters<typeof startJob>[1]);
  const result = await handle.completion;
  assert.equal(
    result.requiredOutputCheck?.status,
    "complete",
    "a non-empty fenced table is content of the declared section",
  );
  assert.equal(result.ok, true, "the declared report is delivered when its section has content");
} finally {
  clearJobsForTesting();
}
