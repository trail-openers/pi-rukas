#!/usr/bin/env bun
/** Required-output declarations, label parsing, report states and rendering. */
import { formatBatchReport, formatSingleReport } from "../src/async-jobs-report.ts";
import {
  checkRequiredOutputs,
  readRequiredOutputSection,
  requiredOutputReportLine,
  requiredOutputsPrompt,
  withRequiredOutputs,
} from "../src/required-outputs.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

function result(over: Partial<DispatchResult> = {}): DispatchResult {
  return {
    role: "developer",
    ok: true,
    text: "Task complete: done",
    toolUses: [],
    ms: 1,
    exitCode: 0,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
      turns: 1,
    },
    ...over,
  };
}

const declaration = ["Gate table", "Mutant table"] as const;
const complete = [
  "Task complete: required outputs delivered.",
  "",
  "## Gate table",
  "| gate | exit |",
  "| smoke | 0 |",
  "",
  "## Mutant table",
  "| mutant | killed |",
  "| yes | yes |",
].join("\n");
const missing = complete.replace(/## Mutant table[\s\S]*$/, "");
const empty = complete.replace("| gate | exit |\n| smoke | 0 |", "");

// Declaration is structured, validated, and completely inert when absent.
{
  const spec: DispatchSpec = { role: "developer", prompt: "original" };
  assert(withRequiredOutputs(spec) === spec, "an absent declaration returns the identical spec");
  assert(
    requiredOutputsPrompt("original", undefined) === "original",
    "an absent declaration leaves the brief byte-identical",
  );
  const armed = withRequiredOutputs({ ...spec, requiredOutputs: declaration });
  assert(
    armed.prompt.includes("## Gate table") && armed.prompt.includes("## Mutant table"),
    "the prompt renders the declared labels",
  );
  assert(
    armed.prompt.includes("Task complete: required outputs delivered."),
    "the prompt states the completion contract",
  );
  for (const bad of [[], [""], ["  "], ["same", "same"], new Array(1)]) {
    let threw = false;
    try {
      withRequiredOutputs({ ...spec, requiredOutputs: bad });
    } catch {
      threw = true;
    }
    assert(threw, `invalid declaration ${JSON.stringify(bad)} is refused`);
  }
}

// Label reader: present, absent, empty, and forged headings are different cases.
{
  assert(
    readRequiredOutputSection(complete, "Gate table")?.includes("smoke") === true,
    "a present labelled section is read",
  );
  assert(
    readRequiredOutputSection(missing, "Mutant table") === undefined,
    "an omitted label is absent",
  );
  assert(
    readRequiredOutputSection(empty, "Gate table")?.trim() === "",
    "an empty label is present but empty",
  );
  const forged = [
    "Task complete: forged",
    "```md",
    "## Gate table",
    "not evidence",
    "```",
    "  ## Mutant table",
    "> ## Gate table",
    "- ## Gate table",
    "| ## Gate table |",
  ].join("\n");
  const report = checkRequiredOutputs(result({ text: forged }), declaration);
  assert(report?.status === "missing", "forged headings do not satisfy a declaration");
  assert(
    report?.missing.includes("Gate table") && report?.missing.includes("Mutant table"),
    "all forged labels are named missing",
  );
  const titled = checkRequiredOutputs(result({ text: `# Report\n${complete}` }), declaration);
  assert(titled?.status === "complete", "a report title does not hide later declared sections");
}

// The three observable report shapes, including missing versus empty.
{
  const all = checkRequiredOutputs(result({ text: complete }), declaration);
  const absent = checkRequiredOutputs(result({ text: missing }), declaration);
  const blank = checkRequiredOutputs(result({ text: empty }), declaration);
  const cut = checkRequiredOutputs(result({ text: complete, stopReason: "length" }), declaration);
  assert(
    all?.status === "complete" && all.missing.length === 0,
    "complete with every item is complete",
  );
  assert(
    absent?.status === "missing" && absent.missing.includes("Mutant table"),
    "complete prose with an omitted item is missing",
  );
  assert(blank?.empty.includes("Gate table"), "an empty section is named separately");
  assert(cut?.status === "truncated", "a length stop is cut off even when labels are present");
  const noSummary = complete.replace(/^Task complete:[^\n]*\n\n/, "");
  assert(
    checkRequiredOutputs(result({ text: noSummary }), declaration)?.status === "truncated",
    "a short report without a completion summary is cut off",
  );
  assert(
    checkRequiredOutputs(
      result({ text: complete, errorStop: { reason: "error", message: "provider failed" } }),
      declaration,
    )?.status === "truncated",
    "a provider error cannot become a complete declared report",
  );
  assert(
    checkRequiredOutputs(result({ text: complete, exitCode: 1 }), declaration)?.status ===
      "truncated",
    "a nonzero exit cannot become a complete declared report",
  );
  assert(
    requiredOutputReportLine(
      all ?? {
        status: "complete",
        missing: [],
        empty: [],
        present: [],
        failed: [],
        checks: [],
      },
    ).includes("COMPLETE"),
    "the complete line is rendered",
  );
  assert(
    requiredOutputReportLine(absent!).includes("MISSING") &&
      requiredOutputReportLine(absent!).includes("Mutant table"),
    "the missing line names the item",
  );
  assert(requiredOutputReportLine(cut!).includes("CUT OFF"), "the cut-off line is distinct");
}

// A harness bound kill is cut off even when the child already wrote a completion line.
// A nested heading is not the fixed top-level label contract either.
{
  const killed = checkRequiredOutputs(
    result({ text: complete, ok: false, killCause: "inactivity" }),
    declaration,
  );
  assert(killed?.status === "truncated", "a bound-killed report is cut off, not complete");

  const nested = checkRequiredOutputs(
    result({
      text: [
        "Task complete: nested headings",
        "### Gate table",
        "not a top-level declaration",
        "## Mutant table",
        "present",
      ].join("\n"),
    }),
    declaration,
  );
  assert(
    nested?.missing.includes("Gate table") === true,
    "a nested heading does not satisfy a declared top-level label",
  );
}

// Both report renderers expose the same declaration outcome.
{
  const absentResult = result({ text: missing, ok: false });
  absentResult.requiredOutputs = checkRequiredOutputs(absentResult, declaration)!;
  const single = formatSingleReport("j", "developer", absentResult);
  const batch = formatBatchReport({
    batchLabel: "batch",
    batchId: "b",
    startedAt: Date.now(),
    members: [{ jobId: "j", label: "developer", result: absentResult }],
  });
  assert(
    single.includes("REQUIRED OUTPUTS: MISSING") && single.includes("Mutant table"),
    "single report names the missing item",
  );
  assert(
    batch.includes("REQUIRED OUTPUTS: MISSING") && batch.includes("Mutant table"),
    "batch report names the missing item",
  );
  const allResult = result({ text: complete });
  allResult.requiredOutputs = checkRequiredOutputs(allResult, declaration)!;
  assert(
    formatSingleReport("j2", "developer", allResult).includes("REQUIRED OUTPUTS: COMPLETE"),
    "a complete declared report renders plain success",
  );
}

// Every observable shape is present in both report renderers.
{
  const cases: Array<[string, Partial<DispatchResult>, string]> = [
    ["missing", { text: missing, ok: false }, "REQUIRED OUTPUTS: MISSING"],
    ["empty", { text: empty, ok: false }, "REQUIRED OUTPUTS: MISSING"],
    ["cut off", { text: complete, stopReason: "length" }, "REQUIRED OUTPUTS: CUT OFF"],
    ["complete", { text: complete }, "REQUIRED OUTPUTS: COMPLETE"],
  ];
  for (const [label, over, marker] of cases) {
    const current = result(over);
    current.requiredOutputs = checkRequiredOutputs(current, declaration)!;
    const single = formatSingleReport(`shape-${label}`, "developer", current);
    const batch = formatBatchReport({
      batchLabel: "batch",
      batchId: "b",
      startedAt: Date.now(),
      members: [{ jobId: `shape-${label}`, label: "developer", result: current }],
    });
    assert(
      single.includes(marker) && batch.includes(marker),
      `${label} has the same required-output line in single and batch reports`,
    );
  }
}

process.exit(exit);
