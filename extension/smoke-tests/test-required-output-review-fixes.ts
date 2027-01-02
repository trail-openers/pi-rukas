#!/usr/bin/env bun
/** Regression rows for the required-output review round. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  clearJobsForTesting,
  jobStatusSnapshot,
  startBatch,
  startJob,
} from "../src/async-jobs.ts";
import { looksLikeRequiredOutputCompletion } from "../src/report-completeness.ts";
import {
  checkRequiredOutputs,
  finalizeRequiredOutputs,
  readRequiredOutputSection,
  validateRequiredOutputs,
} from "../src/required-outputs.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}
const result = (text: string, over: Partial<DispatchResult> = {}): DispatchResult => ({
  role: "developer",
  ok: true,
  text,
  toolUses: [],
  ms: 1,
  exitCode: 0,
  ...over,
});
const pi = { sendUserMessage: () => {} } as unknown as ExtensionAPI;

{
  const complete = checkRequiredOutputs(
    result("Task complete\n\n## Gate table\npassed\n\nTask complete: required outputs delivered."),
    ["Gate table"],
  );
  assert(complete.status === "complete", "the contract's trailing summary is accepted after sections");
  for (const [label, text] of [
    ["failure status", "Status: FAILED\n\n## Gate table\npassed"],
    ["missing-output summary", "Task complete: required outputs missing\n\n## Gate table\npassed"],
    ["undelivered-output summary", "Task complete: required outputs not delivered\n\n## Gate table\npassed"],
    ["unverified status", "Status: not verified\n\n## Gate table\npassed"],
    ["indented summary", " Task complete\n\n## Gate table\npassed"],
    ["fenced summary", "```\nTask complete\n```\n\n## Gate table\npassed"],
  ] as const) {
    assert(!looksLikeRequiredOutputCompletion(text), `${label} is not completion`);
  }
}

for (const [label, text] of [
  [
    "HTML comment close/reopen",
    "<!--\n--> <!--\n## Gate table\npassed\n-->\nTask complete: required outputs delivered.",
  ],
  [
    "raw HTML block",
    "<pre>\n## Gate table\npassed\n</pre>\n\nTask complete: required outputs delivered.",
  ],
  ["fence info comment", "``` <!-- -->\n## Gate table\n```\nTask complete"],
] as const) {
  assert(!readRequiredOutputSection(text, "Gate table").present, `${label} cannot forge a section`);
}

for (const text of [
  "Task complete\n\n## Gate table\nTask complete: required outputs delivered.",
  "Task complete\n\n## Gate table\nTask complete",
  "Task complete\n\n## Gate table\n```\n```\nTask complete: required outputs delivered.",
  "Task complete\n\n## Gate table\n### Other\nTask complete: required outputs delivered.",
] as const) {
  const check = checkRequiredOutputs(result(text), ["Gate table"]);
  assert(check.empty.includes("Gate table"), "structural lines and the footer do not fill a section");
}

for (const declaration of [
  [{ name: "Changed files", verify: "changed-files" }],
  [{ name: "Line count", path: "lines.txt" }],
  [{ name: "Line count", path: "lines.txt", expected: 1, maxLines: 2 }],
] as const) {
  let refused = false;
  try {
    validateRequiredOutputs(declaration);
  } catch {
    refused = true;
  }
  assert(refused, "an unconstrained or ambiguous harness declaration is refused");
}

{
  const continued = await finalizeRequiredOutputs(
    ["Gate table"],
    result("Task complete\n\n## Other\ncontent"),
    {
      reask: async () => ({
        ok: false,
        reason: "timeout",
        ran: true,
        stderrTail: "provider boom",
        exit: { exitCode: 7 },
      }),
    },
  );
  assert(
    continued.requiredOutputCheck?.status === "truncated",
    "a failed continuation remains a cut-off report",
  );
  assert(
    continued.requiredOutputContinuation?.stderrTail === "provider boom" &&
      continued.requiredOutputContinuation.exit?.exitCode === 7,
    "continuation diagnostics survive finalization",
  );
}

{
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const aborted = await finalizeRequiredOutputs(
    ["Gate table"],
    result("Task complete\n\n## Other\ncontent"),
    {
      signal: controller.signal,
      reask: async () => {
        calls++;
        return { ok: true, text: "## Gate table\npassed" };
      },
    },
  );
  assert(calls === 0 && aborted.requiredOutputCheck?.status === "truncated", "cancellation prevents a re-ask");
  assert(aborted.killCause === "abort", "the cancellation is named on the result");
}

{
  clearJobsForTesting();
  const raw = result("Task complete");
  Object.defineProperty(raw, "requiredOutputCheck", {
    get() {
      throw new Error("finalization boom");
    },
  });
  const handle = startJob(pi, {
    label: "ops",
    role: "ops",
    ownerKind: "driver",
    requiredOutputs: ["Gate table"],
    work: async () => raw,
  });
  const settled = await handle.completion;
  assert(!settled.ok, "a finalization exception cannot return the original success");
  assert(jobStatusSnapshot().length === 0, "a finalization exception still releases the job");
  clearJobsForTesting();
}

{
  let refused = false;
  try {
    startBatch(pi, {
      batchLabel: "shared-tree",
      members: [
        {
          label: "derived",
          role: "ops",
          requiredOutputs: [{ name: "Changed files", verify: "changed-files", paths: [] }],
          work: async () => result("Task complete"),
        },
        {
          label: "sibling",
          role: "ops",
          work: async () => result("Task complete"),
        },
      ],
    });
  } catch {
    refused = true;
  }
  assert(refused, "shared-repository parallel changed-file evidence fails closed");
  clearJobsForTesting();
}

process.exit(exit);
