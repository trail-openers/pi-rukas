#!/usr/bin/env bun
/** Public and host channels never republish text the public-text check refused. */
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { summarize } from "../src/lean/command.ts";
import { disclosure, findingsComment } from "../src/lean-direct-proof-telemetry.ts";
import type { Judged } from "../src/lean-direct-proof-telemetry.ts";
import { unprovenDisclosure } from "../src/lean-direct-unproven.ts";
import { WITHHELD } from "../src/lean-public-words.ts";
import { handbackBody } from "../src/lean/handback.ts";
import { createRun } from "../src/lean/state.ts";
import type { LeanRun, Step } from "../src/lean/state.ts";
import { renderLeanStatus } from "../src/work-status.ts";
import { withEnv } from "./lib/env-scope.ts";
import { pinned } from "./lib/hygiene-denylist-fixture.ts";
import { makeAssert, tempDir } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const term = ["example", "private", "host"].join("-");
const privateClaim = `see ${term}`;
const row = {
  severity: "MEDIUM" as const,
  check: "proof-checks/serve.sh",
  claim: privateClaim,
  why: "run 1 of 3 passed",
};
const judged: Judged = {
  finding: { ...row, command: `sh ${row.check}` },
  verdict: { proven: false, why: row.why },
};
const review = {
  key: "7:review:0",
  state: "review",
  startedAt: 1,
  endedAt: 2,
  outcome: { kind: "done", reason: "review done", directUnproven: [row] },
} as unknown as Step;
const run: LeanRun = {
  ...createRun({ issue: 7, version: "test", models: {}, baseSha: "a".repeat(40), branch: "lean/issue-7" }),
  state: "handed-back",
  result: { code: 10, reason: "handed back" },
  steps: [review],
};

const dir = tempDir();
await withEnv(pinned(dir.dir, [term]).env, async () => {
  const report = handbackBody(7, {
    needed: "review done",
    branch: "lean/issue-7",
    pr: { kind: "none" },
    steps: [review],
  });
  const hostStep = {
    key: "7:handback:0",
    state: "handback",
    startedAt: 3,
    endedAt: 4,
    outcome: { kind: "done", posted: false, channel: "host", report },
  } as unknown as Step;
  const projected = leanIssueResult({ ...run, steps: [review, hostStep] }, 10, "/repo");
  const outputs: [string, string][] = [
    ["disclosure", unprovenDisclosure([row])],
    ["summary", summarize({ run, code: 10, state: "handed-back" }, 7)],
    ["status", renderLeanStatus(run, "/repo")],
    ["handback", report],
    ["host handoff", projected.handoff?.body ?? ""],
    ["PR comment", findingsComment([judged])],
    ["review reason", disclosure([judged])],
    ["host failure", JSON.stringify(projected)],
  ];
  for (const [label, text] of outputs)
    assert(!text.includes(privateClaim) && text.includes(WITHHELD), `${label} withholds the unsafe row`);
  const secret = ["ghp_", "a".repeat(36)].join("");
  const secretRow = disclosure([
    {
      finding: { ...judged.finding, claim: `credential ${secret}` },
      verdict: { proven: false, why: row.why },
    },
  ]);
  assert(
    !secretRow.includes(secret) && (secretRow.includes(WITHHELD) || secretRow.includes("REDACTED")),
    "the bounded reason redacts credentials",
  );
});
dir.cleanup();

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-unproven-public");
