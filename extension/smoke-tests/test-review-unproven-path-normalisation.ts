#!/usr/bin/env bun
import assert from "node:assert/strict";
import { renderLeanStatus } from "../src/work-status.ts";
import { createRun } from "../src/lean/state.ts";
import type { LeanRun, Step } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { tempDir } from "./lib/lean-engine-fixtures.ts";
import { pinned } from "./lib/hygiene-denylist-fixture.ts";

const dir = tempDir();
const term = ["example", "private", "host"].join("-");
const normalizedTerm = `<repo>/${term}`;
const privateClaim = `/repo/${term}`;
const review = {
  key: "7:review:0",
  state: "review",
  startedAt: 1,
  endedAt: 2,
  outcome: {
    kind: "done",
    directUnproven: [
      {
        severity: "MEDIUM",
        claim: privateClaim,
        check: "proof-checks/serve.sh",
        why: "the check passed",
      },
    ],
  },
} as unknown as Step;
const run: LeanRun = {
  ...createRun({
    issue: 7,
    version: "test",
    models: {},
    baseSha: "a".repeat(40),
    branch: "lean/issue-7",
  }),
  state: "handed-back",
  result: { code: 10, reason: "handed back" },
  steps: [review],
};

await withEnv(pinned(dir.dir, [normalizedTerm]).env, async () => {
  const status = renderLeanStatus(run, "/repo");
  assert(!status.includes(privateClaim), "the printed unproven disclosure publishes a path refused after repo normalization");
});
dir.cleanup();
