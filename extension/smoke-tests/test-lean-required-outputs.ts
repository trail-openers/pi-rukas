#!/usr/bin/env bun
/** The lean direct step carries declared report labels into its durable outcome. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execp } from "../src/exec.ts";
import type { DispatchHost } from "../src/async-jobs-lifecycle.ts";
import { runLean } from "../src/lean/engine.ts";
import { registerLeanTool, startLeanRun } from "../src/lean-tool.ts";
import { registerWorkTools } from "../src/work-tool.ts";
import { RequiredOutputTracker } from "../src/lean-required-outputs.ts";
import { childReply } from "./lib/lean-direct-child-turn.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { SOURCE_WRITE } from "./lib/lean-direct-rows.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const declaration = ["Gate table", "Mutant table"] as const;
const complete = [
  "Task complete: required outputs delivered.",
  "## Gate table",
  "smoke: 0",
  "## Mutant table",
  "mutant: killed",
].join("\n");

function directOutcome(run: Awaited<ReturnType<typeof runDirectCase>>): Record<string, unknown> {
  const steps = run.stateFile.steps as Array<{
    state: string;
    outcome?: Record<string, unknown>;
  }>;
  return steps.find((step) => step.state === "direct")?.outcome ?? {};
}

{
  const run = await runDirectCase({
    turns: [{ writes: SOURCE_WRITE }],
    requiredOutputs: declaration,
  });
  try {
    const outcome = directOutcome(run);
    assert(
      outcome.kind === "fell-through",
      "a missing declared label makes the direct step fall through",
    );
    assert(
      JSON.stringify(outcome.missingRequiredOutputs) === JSON.stringify(declaration),
      `the step record names both missing labels (got ${JSON.stringify(outcome.missingRequiredOutputs)})`,
    );
    assert(
      run.prompts.every(
        (prompt) => prompt.includes("## Gate table") && prompt.includes("## Mutant table"),
      ),
      "the declaration reaches every developer brief",
    );
    const status = await execp("git", { argv: ["status", "--porcelain"], cwd: run.wt });
    assert(
      status.stdout.trim() === "" && run.head === run.stateFile.baseSha,
      "a refused direct report leaves no commit and no dirty worktree",
    );
  } finally {
    run.repository.dispose();
  }
}

{
  const run = await runDirectCase({
    turns: [{ writes: SOURCE_WRITE, text: complete }],
    requiredOutputs: declaration,
  });
  try {
    const outcome = directOutcome(run);
    assert(
      outcome.kind === "delivered",
      "a complete declared report still delivers the direct step",
    );
    assert(
      outcome.missingRequiredOutputs === undefined,
      "a complete report records no missing-label field",
    );
  } finally {
    run.repository.dispose();
  }
}

// The durable direct outcome keeps the same cut-off distinction.
{
  const run = await runDirectCase({
    turns: [{ writes: SOURCE_WRITE, stopReason: "length" }],
    requiredOutputs: declaration,
  });
  try {
    const outcome = directOutcome(run);
    assert(outcome.kind === "fell-through", "a cut-off report falls through the direct step");
    assert(
      typeof outcome.reason === "string" && outcome.reason.includes("cut off"),
      `the durable reason names the cut-off report (got ${JSON.stringify(outcome.reason)})`,
    );
    assert(
      outcome.missingRequiredOutputs === undefined,
      "a cut-off report does not invent missing-label fields",
    );
  } finally {
    run.repository.dispose();
  }
}

// No declaration is an identity no-op for the lean brief as well.
{
  const tracker = new RequiredOutputTracker(undefined);
  const spec = { role: "developer", prompt: "original", cwd: "/tmp" };
  assert(tracker.prepare(spec) === spec, "an absent lean declaration preserves the brief object");
}

// A bound-cut report stays a cut-off outcome, not a missing-label refusal.
{
  const tracker = new RequiredOutputTracker(["Gate table"]);
  const brief = tracker.prepare({ role: "developer", prompt: "p", cwd: "/tmp" });
  await tracker.inspect(childReply({ stopReason: "length" }), brief, "/tmp");
  assert(tracker.failedReport, "a cut-off declared report does not deliver the step");
  assert(tracker.fellReason.includes("cut off"), "the step reason names the cut-off report");
  assert(tracker.missingNames.length === 0, "a cut-off report is not assigned a missing label");
}

// Both lean launch tools publish the structured declaration.
{
  const tools = new Map<
    string,
    { parameters: { properties?: Record<string, unknown> } }
  >();
  const pi = {
    registerTool: (def: {
      name: string;
      parameters: { properties?: Record<string, unknown> };
    }) => tools.set(def.name, def),
  } as unknown as ExtensionAPI;
  registerLeanTool(pi);
  registerWorkTools(pi);
  for (const name of ["start_lean_driver", "start_work_driver"]) {
    assert(
      "requiredOutputs" in (tools.get(name)?.parameters.properties ?? {}),
      `${name} accepts requiredOutputs`,
    );
  }
}

// The public lean launcher refuses a bad declaration before launching a job.
{
  const started = await startLeanRun(
    null as unknown as DispatchHost,
    "/tmp/pi-rukas-required-output-invalid",
    { issue: 1, requiredOutputs: [] },
    false,
  );
  assert(
    started.notice === "bad-arguments" && started.detail?.includes("requiredOutputs") === true,
    `the lean launcher rejects an empty declaration (got ${JSON.stringify(started)})`,
  );
}

// The engine refuses a bad declaration before it touches a run record.
{
  let thrown: unknown;
  try {
    await runLean({
      repoRoot: "/tmp/pi-rukas-required-output-invalid",
      issue: 1,
      handlers: {},
      requiredOutputs: [],
    });
  } catch (err) {
    thrown = err;
  }
  assert(
    thrown instanceof Error && thrown.message.includes("requiredOutputs"),
    `the lean engine refuses an empty declaration (got ${String(thrown)})`,
  );
}

process.exit(exit);
