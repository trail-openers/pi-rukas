#!/usr/bin/env bun
/** Regression rows for the required-output review round. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { clearJobsForTesting, jobStatusSnapshot, startBatch, startJob } from "../src/async-jobs.ts";
import { handbackBody } from "../src/lean/handback.ts";
import { requiredOutputEvidenceLines } from "../src/lean/required-output-evidence.ts";
import { looksLikeRequiredOutputCompletion } from "../src/report-completeness.ts";
import { scanReportMarkdown } from "../src/report-markdown.ts";
import {
  checkRequiredOutputs,
  finalizeRequiredOutputs,
  readRequiredOutputSection,
  requiredOutputContract,
  requiredOutputFinalizationFailure,
  requiredOutputReportLine,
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
  assert(
    complete.status === "complete",
    "the contract's trailing summary is accepted after sections",
  );
  for (const [label, text] of [
    ["failure status", "Status: FAILED\n\n## Gate table\npassed"],
    ["missing-output summary", "Task complete: required outputs missing\n\n## Gate table\npassed"],
    [
      "undelivered-output summary",
      "Task complete: required outputs not delivered\n\n## Gate table\npassed",
    ],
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
  assert(
    check.empty.includes("Gate table"),
    "structural lines and the footer do not fill a section",
  );
}

for (const declaration of [
  [{ name: "Changed files", verify: "changed-files" }],
  [{ name: "Line count", path: "lines.txt" }],
  [{ name: "Line count", path: "lines.txt", expected: 1, maxLines: 2 }],
  [
    {
      name: "Changed files",
      verify: "changed-files",
      paths: ["a.ts"],
      expected: ["b.ts"],
    },
  ],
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
  assert(
    calls === 0 && aborted.requiredOutputCheck?.status === "truncated",
    "cancellation prevents a re-ask",
  );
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
  assert(
    settled.requiredOutputCheck?.status === "missing" &&
      settled.requiredOutputCheck.checks?.[0]?.problem?.includes("finalization boom") === true,
    "a finalization exception is a named missing report, not a child cut-off",
  );
  assert(jobStatusSnapshot().length === 0, "a finalization exception still releases the job");
  clearJobsForTesting();
}

{
  clearJobsForTesting();
  const raw = result("Task complete");
  Object.defineProperty(raw, "requiredOutputs", {
    get() {
      throw new Error("alias finalization boom");
    },
  });
  const handle = startJob(pi, {
    label: "alias-error",
    role: "ops",
    ownerKind: "driver",
    work: async () => raw,
  });
  const settled = await handle.completion;
  assert(
    !settled.ok && jobStatusSnapshot().length === 0,
    "an alias getter failure cannot return raw success or leak the job",
  );
  clearJobsForTesting();
}

{
  clearJobsForTesting();
  const raw = result("Task complete");
  Object.defineProperty(raw, "requiredOutputCheck", {
    get() {
      throw new Error("derived finalization boom");
    },
  });
  const handle = startJob(pi, {
    label: "ops",
    role: "ops",
    ownerKind: "driver",
    requiredOutputs: [{ name: "Changed files", verify: "changed-files", paths: [] }],
    work: async () => raw,
  });
  const settled = await handle.completion;
  const row = settled.requiredOutputCheck?.checks?.[0];
  assert(
    row?.section === "present" &&
      row.verification === "not-verified" &&
      settled.requiredOutputCheck?.missing.includes("Changed files") !== true,
    "a finalization error does not turn a harness-derived item into a child-missing section",
  );
  clearJobsForTesting();
}

{
  clearJobsForTesting();
  const messages: string[] = [];
  const batchPi = {
    sendUserMessage: (content: string) => messages.push(content),
  } as unknown as ExtensionAPI;
  const raw = result("Task complete");
  Object.defineProperty(raw, "requiredOutputCheck", {
    get() {
      throw new Error("batch finalization boom");
    },
  });
  startBatch(batchPi, {
    batchLabel: "required-finalization",
    members: [
      {
        label: "ops",
        role: "ops",
        requiredOutputs: ["Gate table"],
        work: async () => raw,
      },
    ],
  });
  for (let i = 0; i < 40 && messages.length === 0; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert(
    messages[0]?.includes("Gate table") && messages[0]?.includes("REQUIRED OUTPUTS:"),
    "a batch finalization error names the declared missing item",
  );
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

  let lineRefused = false;
  try {
    startBatch(pi, {
      batchLabel: "shared-line-tree",
      members: [
        {
          label: "derived",
          role: "ops",
          requiredOutputs: [
            {
              name: "Line count",
              verify: "line-count",
              path: "package.json",
              expected: 1,
            },
          ],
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
    lineRefused = true;
  }
  assert(lineRefused, "shared-repository line-count evidence fails closed too");
  clearJobsForTesting();
}

{
  const forged = ["Task complete", "## Gate table", "## Other <!-- -->"].join("\n");
  assert(
    checkRequiredOutputs(result(forged), ["Gate table"]).empty.includes("Gate table"),
    "a comment-bearing heading cannot fill an empty declared section",
  );
  for (const text of [
    "<article>\n## Gate table\npassed\n</article>\n\nTask complete: required outputs delivered.",
    "<!-- <pre>\n</pre>\n## Gate table\npassed\n-->\nTask complete: required outputs delivered.",
    "`code\nTask complete: required outputs delivered.\n`\n\n## Gate table\npassed",
  ]) {
    assert(
      !readRequiredOutputSection(text, "Gate table").present ||
        !looksLikeRequiredOutputCompletion(text),
      "raw HTML and multiline code cannot forge required-output structure",
    );
  }
  const started = Date.now();
  scanReportMarkdown(`# a${" ".repeat(200_000)}b`);
  assert(Date.now() - started < 5_000, "heading parsing is linear on whitespace-heavy input");
}

for (const text of [
  "Status: missing\n\n## Gate table\npassed",
  "Status: fail\n\n## Gate table\npassed",
  "Task complete: not complete\n\n## Gate table\npassed",
  "Task complete\nREQUIRED OUTPUTS: complete report, missing or empty - Gate table\n\n## Gate table\npassed",
]) {
  assert(
    !looksLikeRequiredOutputCompletion(text),
    "explicit unsuccessful status is not completion",
  );
}

{
  const failed = requiredOutputFinalizationFailure(
    ["Gate table"],
    result("Task complete"),
    new Error("harness boom"),
  );
  assert(
    failed.requiredOutputCheck?.status === "missing" &&
      failed.requiredOutputCheck.finalizationError === "Error: harness boom" &&
      requiredOutputReportLine(failed).includes("finalization failed"),
    "a harness finalization failure is named instead of a child cut-off",
  );
}

for (const text of [
  requiredOutputContract(["Gate table"]).replace(
    "Required report sections",
    "required   report sections",
  ),
  `Task complete\nX${requiredOutputContract(["Gate table"])}## Gate table\npassed`,
  requiredOutputContract(["Gate table"])
    .replace("Required report sections", "Instructions")
    .replaceAll("`", ""),
]) {
  assert(
    checkRequiredOutputs(result(text), ["Gate table"]).missing.includes("Gate table"),
    "an altered contract echo cannot forge a declared section",
  );
}

for (const name of ["Gate table ##", "bad`name", "Required report sections"]) {
  let refused = false;
  try {
    validateRequiredOutputs([name]);
  } catch {
    refused = true;
  }
  assert(refused, `an unrenderable declaration name is refused: ${name}`);
}

{
  const lines = requiredOutputEvidenceLines(
    ["Gate table", { name: "Changed files", verify: "changed-files", paths: [] }],
    {
      status: "complete",
      present: ["Gate table", "Changed files"],
      missing: [],
      empty: [],
      failed: [],
      checks: [
        { name: "Gate table", section: "present", verification: "claimed" },
        { name: "Changed files", section: "present", verification: "verified" },
      ],
    },
  );
  assert(
    lines.some((line) => line.includes("Gate table") && line.includes("child-claimed")) &&
      lines.some((line) => line.includes("Changed files") && line.includes("harness-verified")),
    "mixed PR evidence separates child claims from harness-derived results",
  );
  const handback = handbackBody(1, {
    needed: "needs work",
    branch: "lean/issue-1",
    pr: { kind: "none" },
    requiredOutputs: [
      "Gate table",
      { name: "Line count", verify: "line-count", path: "x", expected: 1 },
    ],
    requiredOutputEvidence: {
      status: "complete",
      present: ["Gate table", "Line count"],
      missing: [],
      empty: [],
      failed: [],
      checks: [
        { name: "Gate table", section: "present", verification: "claimed" },
        { name: "Line count", section: "present", verification: "verified" },
      ],
    },
  });
  assert(
    handback.includes("Gate table: child-claimed") &&
      handback.includes("Line count: harness-verified"),
    "the hand-off uses the same claim-versus-evidence labels",
  );
}

process.exit(exit);
