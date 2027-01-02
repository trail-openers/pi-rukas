#!/usr/bin/env bun
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { runDirectAttempt } from "../src/lean-direct-step.ts";
import type { DirectStepDeps } from "../src/lean-direct-deps.ts";
import { dispatchUsageRow } from "../src/lean/step-budget.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { repairRepo } from "./lib/lean-repair-fixture.ts";
import { result } from "./lib/lean-review-fixtures.ts";

const { repoRoot, wt, delivered, ctx, deps } = repairRepo();
try {
  let dispatches = 0;
  let reviews = 0;
  const reviewerRow = () =>
    dispatchUsageRow(result({ role: "code-review-specialist", text: "Task complete" }));
  const configured: DirectStepDeps = {
    ...deps,
    requiredOutputs: ["Gate table"],
    dispatch: async (spec) => {
      dispatches++;
      put(spec.cwd as string, "src.ts", `export const value = ${dispatches + 2};\n`);
      return result({
        role: "developer",
        text:
          dispatches === 3
            ? "Task complete\n\n## Other\ncontent"
            : "Task complete\n\n## Gate table\npassed",
      });
    },
    review: async () => {
      reviews++;
      return {
        complete: true,
        findings: reviews === 1 ? ["finding"] : [],
        rows: [reviewerRow()],
      };
    },
  };
  const verdict = await runDirectAttempt(
    ctx,
    configured,
    wt,
    delivered,
    { problem: "test", criteria: [], size: "S" },
  );
  assert(
    verdict.dispatches?.some(
      (row) => row.requiredOutputIncomplete === true && row.missingRequiredOutputs?.includes("Gate table"),
    ) === true,
    "the review fix child must have recorded the missing declared item",
  );
  assert(verdict.requiredOutputEvidence?.missing.includes("Gate table") === true);
  assert.equal(verdict.kind, "fell-through", "a reviewer row must not mask a developer required-output miss");
  assert(verdict.missingRequiredOutputs?.includes("Gate table"));
} finally {
  rmSync(repoRoot, { recursive: true, force: true });
}
