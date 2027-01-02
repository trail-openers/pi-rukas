#!/usr/bin/env bun
/** Regressions for the required-output report and process-contract review findings. */
import { collapseEvents } from "../src/spawn-collapse-events.ts";
import { dispatchReportDone } from "../src/dispatch-report-done.ts";
import { createRun } from "../src/lean/state.ts";
import { requiredOutputContext } from "../src/lean/run-opts.ts";
import { dispatchUsageRow, requiredOutputFoldBlocked } from "../src/lean/step-budget.ts";
import { checkRequiredOutputs, finalizeRequiredOutputs } from "../src/required-outputs.ts";
import type { DispatchResult } from "../src/types.ts";

let failures = 0;
function check(condition: boolean, message: string): void {
  console.log(`${condition ? "✓" : "✗"} ${message}`);
  if (!condition) failures++;
}

const result = (text: string, over: Partial<DispatchResult> = {}): DispatchResult => ({
  role: "developer",
  ok: true,
  text,
  toolUses: [],
  ms: 1,
  exitCode: 0,
  usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 2 },
  ...over,
});

{
  const contractReport = "## Gate table\npassed\nTask complete: required outputs delivered.";
  const checked = checkRequiredOutputs(result(contractReport), ["Gate table"]);
  check(checked.status === "complete", "the contract's trailing summary completes after sections");
}

{
  const forged = "<!--\nTask complete\n## Gate table\npassed\n-->";
  const checked = checkRequiredOutputs(result(forged), ["Gate table"]);
  check(
    checked.status === "truncated" && checked.missing.includes("Gate table"),
    "HTML comments forge neither labels nor completion summaries",
  );
}

{
  const forged = "    Task complete\n## Gate table\npassed";
  const checked = checkRequiredOutputs(result(forged), ["Gate table"]);
  check(checked.status === "truncated", "indented code is not a completion summary");
}

{
  const signalled = result("Task complete\n## Gate table\npassed", {
    ok: false,
    exitCode: null,
  });
  signalled.requiredOutputCheck = checkRequiredOutputs(signalled, ["Gate table"]);
  const row = dispatchUsageRow(signalled);
  check(
    signalled.requiredOutputCheck.status === "truncated" &&
      row.requiredOutputIncomplete === true &&
      requiredOutputFoldBlocked([row]),
    "a signal-terminated child cannot pass the lean required-output fold gate",
  );
}

{
  const stale = result("Task complete", { killCause: "refusal-loop" });
  check(!dispatchReportDone(stale), "an undeclared stale ok flag cannot hide refusal-loop");
}

{
  const stderrOnly = collapseEvents(
    null,
    null,
    "developer",
    1,
    0,
    "Task complete\n\n## Gate table\npassed",
  );
  const checked = checkRequiredOutputs(stderrOnly, ["Gate table"]);
  check(
    stderrOnly.textFromStderr === true && checked.status === "truncated",
    "stderr is not accepted as a final assistant report",
  );
}

{
  const persisted = createRun({
    issue: 1,
    version: "test",
    models: {},
    baseSha: "0".repeat(40),
    branch: "lean/issue-1",
    requiredOutputs: ["Persisted"],
  });
  const context = requiredOutputContext({ requiredOutputs: ["Replacement"] }, persisted);
  check(
    context.requiredOutputs?.[0] === "Persisted",
    "a resume keeps the declaration persisted at run start",
  );
  const undeclared = createRun({
    issue: 2,
    version: "test",
    models: {},
    baseSha: "0".repeat(40),
    branch: "lean/issue-2",
  });
  check(
    requiredOutputContext({ requiredOutputs: ["Replacement"] }, undeclared).requiredOutputs ===
      undefined,
    "a resume cannot add a declaration to an undeclared run",
  );
}

{
  const first = await finalizeRequiredOutputs(["Gate table"], result("Task complete"), {
    cwd: "/tmp/../tmp",
  });
  const second = await finalizeRequiredOutputs(["Gate table"], first, { cwd: "/tmp" });
  check(second === first, "repeated wrappers reuse one completed verification pass");
  const different = await finalizeRequiredOutputs(["Other table"], first, { cwd: "/tmp" });
  check(
    different !== first && different.requiredOutputCheck?.missing.includes("Other table") === true,
    "a different declaration is finalized independently",
  );
  const changedReport = await finalizeRequiredOutputs(
    ["Gate table"],
    { ...first, ok: true, text: "Task complete\n## Gate table\npassed" },
    { cwd: "/tmp" },
  );
  check(
    changedReport.requiredOutputCheck?.status === "complete",
    "a changed report is rechecked instead of reusing stale sections",
  );
}

process.exit(failures === 0 ? 0 : 1);
