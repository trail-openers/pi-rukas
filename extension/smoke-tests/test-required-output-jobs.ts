#!/usr/bin/env bun
/** Required-output enforcement at single and batch dispatch completion. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { clearJobsForTesting, startBatch, startJob } from "../src/async-jobs.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const inbox: string[] = [];
const pi = {
  sendUserMessage: (content: string) => inbox.push(content),
} as unknown as ExtensionAPI;
const result = (text: string): DispatchResult => ({
  role: "ops",
  ok: true,
  text,
  toolUses: [],
  ms: 1,
  exitCode: 0,
  usage: {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    turns: 1,
  },
});

clearJobsForTesting();
const single = startJob(pi, {
  label: "ops",
  role: "ops",
  requiredOutputs: ["Gate table"],
  work: async () => result("Task complete\n\n## Other\ncontent"),
});
const singleResult = await single.completion;
assert(
  !singleResult.ok && singleResult.requiredOutputCheck?.missing.includes("Gate table"),
  "single dispatch completion refuses the missing section",
);
for (let i = 0; i < 20 && inbox.length === 0; i++)
  await new Promise((resolve) => setTimeout(resolve, 5));
assert(
  inbox[0]?.includes("Gate table") && inbox[0]?.includes("missing or empty"),
  "the single async report names the missing item",
);

clearJobsForTesting();
inbox.length = 0;
startBatch(pi, {
  batchLabel: "required-batch",
  members: [
    {
      label: "missing",
      role: "ops",
      requiredOutputs: ["Gate table"],
      work: async () => result("Task complete"),
    },
    {
      label: "complete",
      role: "ops",
      requiredOutputs: ["Gate table"],
      work: async () => result("Task complete\n\n## Gate table\npassed"),
    },
  ],
});
for (let i = 0; i < 40 && inbox.length === 0; i++)
  await new Promise((resolve) => setTimeout(resolve, 5));
assert(inbox.length === 1, "the batch still emits one consolidated report");
assert(inbox[0]?.includes("1/2 ok"), "an incomplete member is not counted as ok");
assert(inbox[0]?.includes("Gate table"), "the batch report names the missing item");
clearJobsForTesting();

{
  const alias = result("Task complete");
  alias.requiredOutputs = {
    status: "missing",
    present: [],
    missing: ["Gate table"],
    empty: [],
    failed: [],
  };
  const handle = startJob(pi, {
    label: "alias",
    role: "ops",
    work: async () => alias,
  });
  const settled = await handle.completion;
  assert(!settled.ok, "an alias-only incomplete result cannot emit single-job success");
  clearJobsForTesting();
}

{
  inbox.length = 0;
  const alias = result("Task complete");
  alias.requiredOutputs = {
    status: "missing",
    present: [],
    missing: ["Gate table"],
    empty: [],
    failed: [],
  };
  startBatch(pi, {
    batchLabel: "alias-batch",
    members: [{ label: "alias", role: "ops", work: async () => alias }],
  });
  for (let i = 0; i < 40 && inbox.length === 0; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert(inbox[0]?.includes("0/1 ok"), "an alias-only incomplete result cannot emit batch success");
  clearJobsForTesting();
}

process.exit(exit);
