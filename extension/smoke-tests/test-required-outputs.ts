#!/usr/bin/env bun
/** Required-output declaration, fixed-label reading and dispatch completion. */
import {
  describeOutcome,
  formatBatchReport,
  formatSingleReport,
  totalTokens,
} from "../src/async-jobs-report.ts";
import { dispatchReportDone } from "../src/dispatch-report-done.ts";
import { collapseEvents } from "../src/spawn-collapse-events.ts";
import { planLeanVerb } from "../src/headless/work-lean-plan.ts";
import { attemptPrompt } from "../src/lean-direct-attempts-step.ts";
import { directPrompt } from "../src/lean-direct-prompt.ts";
import { directDispatchSpec, dispatchUsageRows } from "../src/lean/step-budget.ts";
import {
  checkRequiredOutputs,
  finalizeRequiredOutputs,
  readRequiredOutputSection,
  requiredOutputContract,
  requiredOutputJobFields,
  requiredOutputReask,
  requiredOutputReportLine,
  validateRequiredOutputs,
  withRequiredOutputContract,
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

const declaration = ["Gate table", "Mutant table"] as const;
const result = (text: string, over: Partial<DispatchResult> = {}): DispatchResult => ({
  role: "developer",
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
    turns: 2,
  },
  ...over,
});

{
  const plan = planLeanVerb(["7", "--required-outputs", '["Gate table"]']);
  assert(
    plan.refusal === undefined && JSON.stringify(plan.requiredOutputs) === '["Gate table"]',
    "the headless lean verb accepts an explicit declaration",
  );
  const bad = planLeanVerb(["7", "--required-outputs", "[]"]);
  assert(bad.refusal?.exitCode === 40, "the headless lean verb refuses a malformed declaration");
}

for (const [label, value] of [
  ["an empty declaration", []],
  ["an empty item name", [" "]],
  ["a duplicate item", ["Gate table", "Gate table"]],
] as const) {
  let thrown = "";
  try {
    validateRequiredOutputs(value);
  } catch (err) {
    thrown = (err as Error).message;
  }
  assert(thrown.length > 0, `${label} is refused before dispatch`);
}

{
  const spec = { role: "developer", prompt: "implement" } as const;
  assert(
    withRequiredOutputContract(spec) === spec,
    "an absent declaration returns the identical spec",
  );
  assert(
    !("requiredOutputs" in requiredOutputJobFields(spec)),
    "an absent declaration adds no job fields",
  );
  const writeFence = { root: "/tmp", repo: "/tmp", scratch: "/tmp/reask" };
  const fields = requiredOutputJobFields({ ...spec, requiredOutputs: declaration }, { writeFence });
  assert(typeof fields.reask === "function", "a fenced developer declaration carries the single-session re-ask seam");
  const noSession = fields.reask === undefined ? undefined : await fields.reask(result("Task complete"), declaration);
  assert(noSession?.ok === false && noSession.reason === "no-session", "the re-ask seam reports a missing session");
  let continuedTrust: boolean | undefined;
  const reask = requiredOutputReask(
    { role: "developer", prompt: "work" },
    {
      writeFence,
      workCycleTrust: true,
      continueSession: async (args) => {
        continuedTrust = args.workCycleTrust;
        return { ok: false, reason: "no-session" };
      },
    },
  );
  const continued = await reask?.(result("Task complete", { transcriptPath: "/tmp/session" }), declaration);
  assert(
    continuedTrust === true && continued?.ran === false,
    "the same-session continuation receives the run's trust stamp",
  );
  assert(requiredOutputJobFields({ ...spec, role: "ops", requiredOutputs: declaration }).reask === undefined, "a non-developer role has no re-ask");
  const opts = {
    issue: 2945,
    spec: { problem: "test", criteria: [], size: "S" as const },
    worktree: "/tmp",
  };
  assert(
    !directPrompt(opts).includes("Required report sections"),
    "the direct brief is unchanged without a declaration",
  );
  const declaredBrief = directPrompt({ ...opts, requiredOutputs: declaration });
  assert(declaredBrief.includes("## Gate table"), "the direct brief carries declared headings");
  const attemptBrief = attemptPrompt({ ...opts, requiredOutputs: declaration });
  assert(attemptBrief.includes("## Gate table"), "the attempts brief carries declared headings");
  assert(
    directDispatchSpec("developer", "fix the gate", "/tmp", declaration).prompt.includes(
      "## Gate table",
    ),
    "every direct dispatch brief carries the fixed contract",
  );
  assert(withRequiredOutputContract({ ...spec, prompt: declaredBrief }).prompt === declaredBrief, "the spawn contract is not duplicated in a direct brief");
  assert(
    requiredOutputContract(declaration).includes("Task complete: required outputs delivered."),
    "the contract names its completion summary",
  );
}

const completeText =
  "Task complete\n\n## Gate table\n\n| gate | exit |\n| --- | --- |\n| smoke | 0 |\n\n## Mutant table\n\nnone";

{
  const collapsed = collapseEvents(null, null, "developer", 0, 0, "provider stderr");
  assert(collapsed.textFromStderr === true, "stderr fallback is not mistaken for a child report");
}

{
  const check = checkRequiredOutputs(result(completeText), declaration);
  assert(check.status === "complete", "all declared headings produce a complete result");
  assert(check.present.length === 2 && check.missing.length === 0, "present rows are named");
  const missing = checkRequiredOutputs(
    result("Task complete\n\n## Gate table\npassed"),
    declaration,
  );
  assert(
    missing.status === "missing" && missing.missing.includes("Mutant table"),
    "a missing heading is named",
  );
  const empty = checkRequiredOutputs(
    result("Task complete\n\n## Gate table\npassed\n\n## Mutant table\n  \n"),
    declaration,
  );
  assert(
    empty.status === "missing" && empty.empty.includes("Mutant table"),
    "an empty heading is distinct from an absent one",
  );
  const cut = checkRequiredOutputs(
    result("Now editing the file", {
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        cost: 0,
        turns: 100,
      },
    }),
    declaration,
  );
  assert(
    cut.status === "truncated",
    "a cut-off report is not a complete report with a missing item",
  );
  const harnessItem = { name: "Changed files", paths: [] } as const;
  const harnessCheck = checkRequiredOutputs(result("Task complete"), [harnessItem]);
  assert(
    !harnessCheck.missing.includes("Changed files"),
    "a harness-derived item does not require a child-supplied list",
  );
  assert(
    !requiredOutputContract([harnessItem]).includes("## Changed files"),
    "the brief does not ask the child to supply a harness-derived list",
  );
}

{
  const forged = [
    "```md",
    "## Gate table",
    "```",
    "  ## Mutant table",
    "> ## Gate table",
    "- ## Mutant table",
    "| ## Gate table |",
  ].join("\n");
  assert(
    !readRequiredOutputSection(forged, "Gate table").present,
    "fenced and quoted labels do not count",
  );
  assert(
    !readRequiredOutputSection(forged, "Mutant table").present,
    "indented and bulleted labels do not count",
  );
  assert(
    checkRequiredOutputs(result(requiredOutputContract(declaration)), declaration).missing.includes(
      "Gate table",
    ),
    "echoing the fixed contract cannot forge a declared section",
  );
  assert(
    checkRequiredOutputs(
      result(requiredOutputContract(declaration).replace(/\n/g, "\r\n")),
      declaration,
    ).missing.includes("Gate table"),
    "CRLF contract echoes cannot forge a declared section either",
  );
}

{
  const original = result("Task complete\n\n## Gate table\npassed");
  const finalized = await finalizeRequiredOutputs(declaration, original);
  assert(
    !finalized.ok && finalized.requiredOutputCheck?.status === "missing",
    "a missing item refuses a plain success",
  );
  assert(
    requiredOutputReportLine(finalized).includes("Mutant table"),
    "the report line names the missing item",
  );
  assert(
    formatSingleReport("j1", "developer", finalized).includes("REQUIRED OUTPUTS:"),
    "the single report renders the contract outcome",
  );
  assert(
    formatBatchReport({
      batchId: "b",
      startedAt: Date.now(),
      members: [{ jobId: "j1", label: "developer", result: finalized }],
    }).includes("REQUIRED OUTPUTS:"),
    "the batch report renders the contract outcome",
  );
  const untouched = await finalizeRequiredOutputs(undefined, original);
  assert(
    untouched === original && untouched.requiredOutputCheck === undefined,
    "an absent declaration changes nothing",
  );
  assert(!dispatchReportDone(finalized), "an incomplete report is not done");
  const raw = result("Task complete", {
    requiredOutputCheck: { status: "missing", present: [], missing: ["Gate table"], empty: [], failed: [] },
  });
  assert(formatSingleReport("j2", "developer", raw).includes("FAILED (required outputs missing or empty)"), "the report formatter refuses an incomplete declared report even before finalization");
  assert(formatBatchReport({ batchId: "b2", startedAt: Date.now(), members: [{ jobId: "j2", label: "developer", result: raw }] }).includes("FAILED (required outputs missing or empty)"), "the batch formatter shares the same refusal");
  const rowless = result("Task complete", {
    requiredOutputCheck: { status: "complete", present: [], missing: [], empty: [], failed: [] },
  });
  assert(!dispatchReportDone(rowless), "a complete status without item rows is not done");
  assert(
    describeOutcome(rowless).status.includes("missing or empty"),
    "the report reader rejects a rowless complete status",
  );
  const staleComplete = result("Now editing", {
    requiredOutputCheck: {
      status: "complete",
      present: ["Gate table"],
      missing: [],
      empty: [],
      failed: [],
      checks: [{ name: "Gate table", section: "present", verification: "claimed" }],
    },
  });
  assert(
    describeOutcome(staleComplete).status.includes("cut off") &&
      requiredOutputReportLine(staleComplete).includes("cut off"),
    "a cached complete status cannot hide a cut-off report",
  );
  const complete = await finalizeRequiredOutputs(declaration, result(completeText));
  assert(complete.ok && requiredOutputReportLine(complete).includes("complete — all declared items satisfied"), "a complete report with every item is plain success");
  const cut = await finalizeRequiredOutputs(declaration, result("Now editing"));
  assert(cut.requiredOutputCheck?.status === "truncated" && requiredOutputReportLine(cut).includes("cut off"), "a cut-off report is named separately from a missing item");
}

{
  let calls = 0;
  const continued = await finalizeRequiredOutputs(
    declaration,
    result("Task complete\n\n## Gate table\npassed\n\n## Mutant table\nnone", {
      stopReason: "length",
    }),
    {
      reask: async () => {
        calls++;
        return { ok: true, text: completeText };
      },
    },
  );
  assert(
    calls === 1 && continued.ok && continued.requiredOutputCheck?.status === "complete",
    "a cut-off report with every section is eligible for its one continuation",
  );
}

{
  let calls = 0;
  const reask = async (): Promise<{ ok: boolean; text: string }> => {
    calls++;
    return { ok: true, text: "## Mutant table\nnone" };
  };
  const first = await finalizeRequiredOutputs(
    declaration,
    result("Task complete\n\n## Gate table\npassed"),
    { reask },
  );
  assert(
    calls === 1 &&
      first.ok === false &&
      first.requiredOutputCheck?.status !== "complete" &&
      first.requiredOutputCheck?.missing.includes("Gate table") === true,
    "a partial continuation cannot borrow the original report's completion",
  );
  assert(first.requiredOutputCheck?.reask?.attempted === true, "the continuation is recorded");
  await finalizeRequiredOutputs(declaration, first, { reask });
  assert(calls === 1, "a second finalization is never silently retried");
}

{
  let calls = 0;
  const first = await finalizeRequiredOutputs(
    declaration,
    result("Task complete\n\n## Gate table\npassed"),
    {
      reask: async () => {
        calls++;
        return { ok: true, text: "Task complete\n\n## Gate table\npassed" };
      },
    },
  );
  assert(
    calls === 1 && first.requiredOutputCheck?.status === "missing",
    "the second miss is reported",
  );
  await finalizeRequiredOutputs(declaration, first, {
    reask: async () => {
      calls++;
      return { ok: true, text: completeText };
    },
  });
  assert(calls === 1, "the second miss is not retried");
}

{
  let calls = 0;
  const marked = await finalizeRequiredOutputs(
    declaration,
    result("Task complete\n\n## Other", {
      requiredOutputCheck: {
        status: "missing",
        present: [],
        missing: ["Gate table"],
        empty: [],
        failed: [],
        reasked: true,
      },
    }),
    {
      reask: async () => {
        calls++;
        return { ok: true, text: completeText };
      },
    },
  );
  assert(
    calls === 0 && marked.requiredOutputCheck?.reasked === true,
    "a persisted re-ask marker cannot be lost and authorize another retry",
  );
}

{
  let calls = 0;
  const aborted = await finalizeRequiredOutputs(
    declaration,
    result("Task complete\n\n## Gate table\npassed", { stopReason: "aborted" }),
    {
      reask: async () => {
        calls++;
        return { ok: true, text: completeText };
      },
    },
  );
  assert(
    calls === 0 && aborted.requiredOutputCheck?.status === "truncated",
    "an aborted report is cut off and is never silently re-asked",
  );
}

{
  let calls = 0;
  const continued = await finalizeRequiredOutputs(
    declaration,
    result("Task complete\n\n## Gate table\npassed", { stopReason: "length" }),
    {
      reask: async () => {
        calls++;
        return { ok: true, text: completeText };
      },
    },
  );
  assert(
    calls === 1 && continued.ok && continued.requiredOutputCheck?.status === "complete",
    "a continuation does not inherit the original length-cut stop reason",
  );
}

{
  const continued = await finalizeRequiredOutputs(
    declaration,
    result("Task complete\n\n## Gate table\npassed"),
    {
      reask: async () => ({
        ok: true,
        text: completeText,
        ms: 7,
        usage: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
      }),
    },
  );
  assert(
    continued.requiredOutputContinuation?.ran === true &&
      continued.requiredOutputContinuation.usage?.output === 3,
    "the continuation's own cost is retained for a separate dispatch row",
  );
  const rows = dispatchUsageRows(continued);
  assert(
    rows.length === 2 && rows[0]?.usage.output === 1 && rows[1]?.usage.output === 3,
    "the first child and continuation are billed as separate rows",
  );
  assert(totalTokens(continued) === 7, "the dispatch token total includes the continuation once");
}

{
  const continued = await finalizeRequiredOutputs(
    declaration,
    result("Task complete\n\n## Gate table\npassed"),
    {
      reask: async () => ({ ok: true, text: completeText, stopReason: "length" }),
    },
  );
  const rows = dispatchUsageRows(continued);
  assert(
    rows[1]?.ok === false && rows[1]?.requiredOutputCutOff === true,
    "a length-cut continuation is a cut-off row, not a successful child",
  );
}

{
  const continued = await finalizeRequiredOutputs(
    declaration,
    result("Task complete\n\n## Gate table\npassed"),
    {
      reask: async () => ({
        ok: true,
        text: "Task complete\n\n## Other\nstill missing",
      }),
    },
  );
  const rows = dispatchUsageRows(continued);
  assert(
    rows[1]?.ok === false &&
      rows[1]?.requiredOutputIncomplete === true &&
      rows[1]?.missingRequiredOutputs?.includes("Gate table") === true,
    "an incomplete continuation is billed as an incomplete row",
  );
}

process.exit(exit);
