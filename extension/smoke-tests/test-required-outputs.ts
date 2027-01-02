#!/usr/bin/env bun
/** Required-output declaration, fixed-label reading and dispatch completion. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { directPrompt } from "../src/lean-direct-prompt.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { dispatchUsageRow, requiredOutputFailure } from "../src/lean/step-budget.ts";
import {
  checkRequiredOutputs,
  finalizeRequiredOutputs,
  readRequiredOutputSection,
  requiredOutputContract,
  requiredOutputJobFields,
  requiredOutputReask,
  requiredOutputReportLine,
  validateRequiredOutputs,
  verifyRequiredOutputs,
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
    "an absent declaration returns the identical brief spec",
  );
  assert(
    !("requiredOutputs" in requiredOutputJobFields(spec)) &&
      !("reask" in requiredOutputJobFields(spec)),
    "an absent declaration adds no job fields",
  );
  const writeFence = { root: "/tmp", repo: "/tmp", scratch: "/tmp/reask" };
  assert(
    typeof requiredOutputJobFields(
      { ...spec, requiredOutputs: declaration },
      { writeFence },
    ).reask === "function",
    "a fenced developer declaration carries the single-session re-ask seam",
  );
  assert(
    requiredOutputJobFields({ ...spec, requiredOutputs: declaration }).reask === undefined,
    "an unfenced dispatch reports a miss without inventing a continuation fence",
  );
  assert(
    requiredOutputJobFields({ ...spec, role: "ops", requiredOutputs: declaration }).reask ===
      undefined,
    "a non-developer role is reported without a re-ask",
  );
  const reask = requiredOutputReask(spec, { writeFence });
  const noSession = reask ? await reask(result("Task complete"), declaration) : undefined;
  assert(noSession?.ok === false && noSession.reason === "no-session", "the re-ask seam reports a missing session without spawning");
  const opts = {
    issue: 2945,
    spec: { problem: "test", criteria: [], size: "S" as const },
    worktree: "/tmp",
  };
  assert(
    !directPrompt(opts).includes("Required report sections"),
    "the direct brief is unchanged without a declaration",
  );
  assert(
    directPrompt({ ...opts, requiredOutputs: declaration }).includes("## Gate table"),
    "the direct brief carries declared headings",
  );
}

const completeText =
  "Task complete\n\n## Gate table\n\n| gate | exit |\n| --- | --- |\n| smoke | 0 |\n\n## Mutant table\n\nnone";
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
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 100 },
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
  const untouched = await finalizeRequiredOutputs(undefined, original);
  assert(
    untouched === original && untouched.requiredOutputCheck === undefined,
    "an absent declaration changes nothing",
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
    calls === 1 && first.requiredOutputCheck?.status === "complete",
    "one continuation can supply the missing section",
  );
  assert(first.requiredOutputCheck?.reask?.attempted === true, "the continuation is recorded");
  await finalizeRequiredOutputs(declaration, first, { reask });
  assert(calls === 1, "a second miss or a second finalization is never silently retried");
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
  const dir = mkdtempSync(path.join(tmpdir(), "required-output-lines-"));
  try {
    const file = path.join(dir, "lines.txt");
    writeFileSync(file, "one\ntwo\n");
    const verified = verifyRequiredOutputs(
      [
        {
          name: "Line cap",
          verify: "line-count",
          path: "lines.txt",
          maxLines: 2,
        },
      ],
      dir,
    );
    assert(verified[0]?.status === "verified", "the harness verifies a line count from the file");
    const failed = verifyRequiredOutputs(
      [
        {
          name: "Line cap",
          verify: "line-count",
          path: "lines.txt",
          maxLines: 1,
        },
      ],
      dir,
    );
    assert(failed[0]?.status === "failed", "a harness-derived line-cap mismatch fails");
    const changed = verifyRequiredOutputs(
      [
        {
          name: "Changed files",
          verify: "changed-files",
          paths: ["not-in-the-diff"],
        },
      ],
      process.cwd(),
    );
    assert(
      changed[0]?.status === "failed",
      "a harness-derived changed-file mismatch is not accepted",
    );
    const finalized = await finalizeRequiredOutputs(
      [{ name: "Changed files", paths: ["not-in-the-diff"] }],
      result("Task complete"),
      { cwd: process.cwd() },
    );
    assert(
      !finalized.ok && requiredOutputReportLine(finalized).includes("not verified"),
      "a harness-derived mismatch fails the dispatch as not verified",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const row = dispatchUsageRow(
    result("Task complete", {
      requiredOutputCheck: {
        status: "missing",
        present: [],
        missing: ["Gate table"],
        empty: [],
        failed: [],
      },
    }),
  );
  assert(
    row.ok === false && row.requiredOutputIncomplete === true,
    "a dispatch row cannot hide an incomplete report",
  );
  assert(
    row.missingRequiredOutputs?.includes("Gate table"),
    "the row carries the missing item names",
  );
  const cutRow = dispatchUsageRow(
    result("Now editing", {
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
  assert(cutRow.requiredOutputCutOff === true, "the row preserves the cut-off shape");
  assert(
    requiredOutputFailure([cutRow])?.includes("cut off"),
    "a bound cut is not reported as a child refusal",
  );
  assert(
    outcomeProblem(
      { kind: "fell-through", missingRequiredOutputs: ["Gate table"] },
      "ready",
    )?.includes("only recorded by a direct"),
    "the durable ownership table refuses the field on a non-dispatching state",
  );
  assert(
    outcomeProblem({ kind: "fell-through", missingRequiredOutputs: ["Gate table"] }, "direct") ===
      undefined,
    "the direct step may record missing required outputs",
  );
  assert(
    buildOutcome({ kind: "fell-through", missingRequiredOutputs: ["Gate table"] }, "direct")
      .missingRequiredOutputs?.[0] === "Gate table",
    "the validated outcome retains the missing item names",
  );
}

process.exit(exit);
