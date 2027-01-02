#!/usr/bin/env bun
/** Regression rows for required-output report shape and lean-child stopping. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatBatchReport } from "../src/async-jobs-batch-report.ts";
import { dispatchReportDone } from "../src/dispatch-report-done.ts";
import { directDeps } from "../src/lean-direct-handler.ts";
import { dispatchUsageRow } from "../src/lean/step-budget.ts";
import { runDirectAttempt } from "../src/lean-direct-step.ts";
import type { DirectStepDeps } from "../src/lean-direct-deps.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { runLean } from "../src/lean/engine.ts";
import { registerLeanTool, startLeanRun } from "../src/lean-tool.ts";
import {
  abortedDispatch,
  checkRequiredOutputs,
  finalizeRequiredOutputs,
} from "../src/required-outputs.ts";
import {
  armRequiredOutputSpawn,
  finalizeSpawnRequiredOutputs,
  guardSpawn,
} from "../src/required-output-spawn.ts";
import { registerWorkTools } from "../src/work-tool.ts";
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
  const cut = checkRequiredOutputs(
    result("Task complete\n\n## Gate table\npassed", {
      ok: false,
      killCause: "timeout",
    }),
    ["Gate table"],
  );
  check(
    cut.status === "truncated",
    "a harness kill is cut off even after a completion summary",
  );
}

{
  const missing = await finalizeRequiredOutputs(["Gate table"], result("Task complete"));
  const report = formatBatchReport({
    batchId: "b",
    batchLabel: "required",
    startedAt: Date.now(),
    members: [{ jobId: "j", label: "developer", result: missing }],
  });
  check(report.includes("incomplete"), "the batch headline is incomplete, not a plain finish");
}

{
  let calls = 0;
  const dispatch: DirectStepDeps["dispatch"] = async () => {
    calls++;
    return result("Task complete");
  };
  const deps: DirectStepDeps = {
    dispatch,
    exec: (async () => ({ stdout: "0".repeat(40), stderr: "", code: 0 })) as DirectStepDeps["exec"],
    configure: async () => ({ verify: {} }),
    arm: () => ({ opts: {}, fired: () => undefined }),
    buildAttempts: 0,
    maxBuildAttempts: 1,
    ensureTree: async () => ({ wt: "/tmp", linked: [] }),
    requiredOutputs: ["Gate table"],
  };
  const ctx = {
    repoRoot: "/tmp",
    issue: 2945,
    exec: deps.exec,
    now: () => 1000,
    run: { branch: "lean/issue-2945", baseSha: "0".repeat(40) },
  } as HandlerCtx;
  const verdict = await runDirectAttempt(ctx, deps, "/tmp", "0".repeat(40), {
    problem: "test",
    criteria: [],
    size: "S",
  });
  check(calls === 1, "a missing first report does not start a finisher retry");
  check(
    verdict.kind === "fell-through" && verdict.missingRequiredOutputs?.includes("Gate table"),
    "the stopped lean step names the missing item",
  );
}

{
  const cut = checkRequiredOutputs(
    result("## Gate table\nall tests pass"),
    ["Gate table"],
  );
  check(cut.status === "truncated", "a marker inside a declared section is not a completion summary");
  const noSummary = checkRequiredOutputs(result("## Gate table\npassed"), ["Gate table"]);
  check(noSummary.status === "truncated", "a short report without a summary is cut off");
  const nested = checkRequiredOutputs(
    result("Task complete\n### Gate table\npassed"),
    ["Gate table"],
  );
  check(nested.missing.includes("Gate table"), "a nested heading does not satisfy a declaration");
  const nonzero = result("Task complete\n## Gate table\npassed", { exitCode: 1, ok: false });
  const checked = checkRequiredOutputs(nonzero, ["Gate table"]);
  nonzero.requiredOutputCheck = checked;
  check(checked.status === "truncated" && !dispatchReportDone(nonzero), "a nonzero exit is never done");
}

{
  let calls = 0;
  const recovered = await finalizeRequiredOutputs(
    ["Gate table"],
    result("Task complete\n## Other\ncontent", {
      stopReason: "length",
      transcriptPath: "/tmp/required-output-session",
    }),
    {
      reask: async () => {
        calls++;
        return { ok: true, text: "Task complete\n## Gate table\npassed", exitCode: 0 };
      },
    },
  );
  check(
    calls === 1 && recovered.ok && recovered.requiredOutputCheck?.status === "complete",
    "a cut-off report with a missing label gets one same-session re-ask",
  );
}

{
  const tools = new Map<string, { parameters: { properties?: Record<string, unknown> } }>();
  const pi = {
    registerTool: (definition: { name: string; parameters: { properties?: Record<string, unknown> } }) =>
      tools.set(definition.name, definition),
  } as unknown as ExtensionAPI;
  registerLeanTool(pi);
  registerWorkTools(pi);
  for (const name of ["start_lean_driver", "start_work_driver"])
    check(
      "requiredOutputs" in (tools.get(name)?.parameters.properties ?? {}),
      `${name} accepts the structured declaration`,
    );
  const started = await startLeanRun(
    null as unknown as Parameters<typeof startLeanRun>[0],
    "/tmp/required-output-invalid",
    { issue: 1, requiredOutputs: [] },
    false,
  );
  check(
    started.notice === "bad-arguments" && started.detail?.includes("requiredOutputs") === true,
    "the lean launcher refuses an empty declaration before launching",
  );
  let engineError = "";
  try {
    await runLean({ repoRoot: "/tmp/required-output-invalid", issue: 1, handlers: {}, requiredOutputs: [] });
  } catch (err) {
    engineError = (err as Error).message;
  }
  check(engineError.includes("requiredOutputs"), "the lean engine refuses a bad declaration before a record");
}

{
  const ctx = {
    repoRoot: "/tmp",
    issue: 2945,
    now: () => 1000,
    run: {
      branch: "lean/issue-2945",
      baseSha: "0".repeat(40),
      counters: { buildAttempts: 0 },
      requiredOutputs: ["Gate table"],
    },
  } as unknown as HandlerCtx;
  const deps = directDeps(false, "/tmp", ctx);
  check(deps.requiredOutputs?.[0] === "Gate table", "production lean dependencies carry the run declaration");
}

{
  const armed = armRequiredOutputSpawn({
    role: "developer",
    prompt: "implement",
    requiredOutputs: ["Gate table"],
  });
  const wrapped = await finalizeSpawnRequiredOutputs(
    armed,
    { requiredOutputReask: async () => ({ ok: false, reason: "no-session" }) },
    result("Task complete"),
  );
  check(
    !wrapped.ok && wrapped.requiredOutputCheck?.missing.includes("Gate table"),
    "the common spawn wrapper refuses a missing declared section",
  );
  const aborted = await abortedDispatch({
    role: "developer",
    prompt: "implement",
    requiredOutputs: ["Gate table"],
  });
  check(
    !aborted.ok && aborted.requiredOutputCheck?.status === "truncated",
    "an aborted dispatch still carries its required-output outcome",
  );
  const guarded = await guardSpawn(
    { role: "developer", prompt: "implement" },
    {},
    async () => result("Task complete"),
  );
  check(guarded.text === "Task complete", "the spawn guard still calls the child seam");
  const cutRow = dispatchUsageRow(
    result("Task complete", {
      stopReason: "length",
      requiredOutputCheck: {
        status: "truncated",
        present: [],
        missing: ["Gate table"],
        empty: [],
        failed: [],
      },
    }),
  );
  check(
    cutRow.requiredOutputCutOff === true && cutRow.missingRequiredOutputs === undefined,
    "an explicit cut does not invent missing-label names",
  );
}

process.exit(failures === 0 ? 0 : 1);
