#!/usr/bin/env bun
import assert from "node:assert/strict";
import { clearJobsForTesting, startJob } from "../src/async-jobs.ts";
import type { DispatchResult } from "../src/types.ts";

const pi = { sendUserMessage: () => {} } as unknown as Parameters<typeof startJob>[0];

for (const text of ["Status: not green\n\n## Gate table\npassed", "Offline gate: red\n\n## Gate table\npassed"]) {
  clearJobsForTesting();
  const original: DispatchResult = {
    role: "developer",
    ok: true,
    text,
    toolUses: [],
    ms: 1,
    exitCode: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
  };
  const handle = startJob(pi, {
    label: "developer",
    role: "developer",
    ownerKind: "driver",
    requiredOutputs: ["Gate table"],
    work: async () => original,
  } as unknown as Parameters<typeof startJob>[1]);
  const result = await handle.completion;
  assert.equal(result.ok, false, `an explicit unsuccessful report must not be delivered: ${text.split("\n")[0]}`);
  assert.notEqual(result.requiredOutputCheck?.status, "complete");
}

clearJobsForTesting();
