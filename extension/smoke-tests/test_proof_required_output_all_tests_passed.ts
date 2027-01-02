#!/usr/bin/env bun
import assert from "node:assert/strict";
import { clearJobsForTesting, startJob } from "../src/async-jobs.ts";
import type { DispatchResult } from "../src/types.ts";

const pi = { sendUserMessage: () => {} } as unknown as Parameters<typeof startJob>[0];
const original: DispatchResult = {
  role: "developer",
  ok: true,
  text: "All tests passed\n\n## Gate table\npassed",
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
    "the established 'All tests passed' completion summary remains a completion shape",
  );
  assert.equal(result.ok, true);
} finally {
  clearJobsForTesting();
}
