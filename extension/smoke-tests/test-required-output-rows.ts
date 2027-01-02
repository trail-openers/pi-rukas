#!/usr/bin/env bun
/** Lean dispatch rows and required-output ownership records. */
import { describeOutcome } from "../src/async-jobs-report.ts";
import { dispatchesProblem } from "../src/lean/state-dispatches.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import {
  dispatchUsageRow,
  requiredOutputFailure,
  requiredOutputFoldBlocked,
  requiredOutputVerdictFields,
} from "../src/lean/step-budget.ts";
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
  const inconsistent = result("Task complete", {
    requiredOutputCheck: {
      status: "complete",
      present: [],
      missing: ["Gate table"],
      empty: [],
      failed: [],
    },
  });
  assert(
    describeOutcome(inconsistent).status.includes("missing or empty"),
    "a report reader cannot trust a contradictory complete status",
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
    cutRow.missingRequiredOutputs?.includes("Gate table"),
    "a cut-off row still records the missing item names",
  );
  assert(
    requiredOutputFailure([cutRow])?.includes("cut off") &&
      requiredOutputFailure([cutRow])?.includes("Gate table"),
    "a bound cut is not reported as a child refusal and keeps its missing names",
  );
  assert(
    outcomeProblem(
      { kind: "fell-through", missingRequiredOutputs: ["Gate table"] },
      "ready",
    )?.includes("only recorded by a direct"),
    "the ownership table refuses the field on a non-dispatching state",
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

{
  const stale = result("Now editing", {
    requiredOutputCheck: {
      status: "complete",
      present: ["Gate table"],
      missing: [],
      empty: [],
      failed: [],
      checks: [{ name: "Gate table", section: "present", verification: "claimed" }],
    },
  });
  const row = dispatchUsageRow(stale);
  assert(
    row.requiredOutputIncomplete === true && row.requiredOutputCutOff === true,
    "a stale complete check cannot hide a report with no completion marker",
  );
}

{
  const incomplete = dispatchUsageRow(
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
  const recovered = dispatchUsageRow(
    result("Task complete\n\n## Gate table\npassed", {
      requiredOutputCheck: {
        status: "complete",
        present: ["Gate table"],
        missing: [],
        empty: [],
        failed: [],
        checks: [{ name: "Gate table", section: "present", verification: "claimed" }],
      },
    }),
  );
  assert(
    !requiredOutputFoldBlocked([incomplete, recovered]),
    "a later complete finisher report is not blocked by the first miss",
  );
  assert(
    requiredOutputFoldBlocked([incomplete, recovered], [incomplete]),
    "an explicitly selected incomplete attempt remains blocked",
  );
  assert(
    requiredOutputVerdictFields([incomplete, recovered])?.missingRequiredOutputs === undefined,
    "recovery does not carry stale missing-item evidence",
  );
  assert(
    requiredOutputFailure([incomplete, recovered]) === undefined,
    "a recovered report has no required-output failure reason",
  );
  assert(
    dispatchesProblem([{ ...incomplete, ok: true }]) !== undefined,
    "the durable loader refuses an ok row with an incomplete report",
  );
  assert(
    dispatchesProblem([
      {
        ...incomplete,
        ok: false,
        requiredOutputIncomplete: undefined,
        missingRequiredOutputs: ["Gate table"],
      },
    ]) !== undefined,
    "the durable loader refuses missing names without an incomplete flag",
  );
}

process.exit(exit);
