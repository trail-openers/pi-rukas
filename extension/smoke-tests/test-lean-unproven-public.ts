#!/usr/bin/env bun
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
/** Public and host channels must not republish text the public-text check refused. */
import { disclosure, findingsComment } from "../src/lean-direct-proof-telemetry.ts";
import type { Judged } from "../src/lean-direct-proof-telemetry.ts";
import { unprovenDisclosure } from "../src/lean-direct-unproven.ts";
import { WITHHELD } from "../src/lean-public-words.ts";
import { summarize } from "../src/lean/command.ts";
import { handbackBody } from "../src/lean/handback.ts";
import { createRun } from "../src/lean/state.ts";
import type { LeanRun, Step } from "../src/lean/state.ts";
import { renderLeanStatus } from "../src/work-status.ts";
import { withEnv } from "./lib/env-scope.ts";
import { pinned } from "./lib/hygiene-denylist-fixture.ts";
import { makeAssert, tempDir } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const claim = `The accepted connection is never served ${"x".repeat(220)}`;
const why = "run 1 of 3 failed without an assertion failure";
const judged: Judged = {
  finding: {
    severity: "MEDIUM",
    check: "proof-checks/serve.sh",
    command: "sh proof-checks/serve.sh",
    claim,
  },
  verdict: { proven: false, why },
};
const row = {
  severity: "MEDIUM" as const,
  check: judged.finding.check,
  claim,
  why,
};
const reviewStep = {
  key: "7:review:0",
  state: "review",
  startedAt: 1,
  endedAt: 2,
  outcome: { kind: "done", reason: "review done", directUnproven: [row] },
} as unknown as Step;

// The terms are assembled so the tracked test does not itself contain a private address or entry.
{
  const check = async (privateClaim: string, terms: readonly string[]) => {
    const dir = tempDir();
    const privateRow = { ...row, claim: privateClaim };
    const privateReview = {
      ...reviewStep,
      outcome: { ...reviewStep.outcome, directUnproven: [privateRow] },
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
      steps: [privateReview],
    };
    const privateJudged = {
      ...judged,
      finding: { ...judged.finding, claim: privateClaim },
    };
    await withEnv(pinned(dir.dir, terms).env, async () => {
      const report = handbackBody(7, {
        needed: "review done",
        branch: "lean/issue-7",
        pr: { kind: "none" },
        steps: [privateReview],
      });
      const hostStep = {
        key: "7:handback:0",
        state: "handback",
        startedAt: 3,
        endedAt: 4,
        outcome: { kind: "done", posted: false, channel: "host", report },
      } as unknown as Step;
      const projected = leanIssueResult({ ...run, steps: [privateReview, hostStep] }, 10, "/repo");
      const reasonReview = {
        ...privateReview,
        outcome: {
          ...privateReview.outcome,
          kind: "error",
          reason: `review incomplete; ${disclosure([privateJudged])}`,
        },
      } as unknown as Step;
      const reasonProjected = leanIssueResult(
        { ...run, steps: [reasonReview, hostStep] },
        10,
        "/repo",
      );
      const outputs: [string, string][] = [
        ["disclosure", unprovenDisclosure([privateRow])],
        ["summary", summarize({ run, code: 10, state: "handed-back" }, 7)],
        ["status", renderLeanStatus(run, "/repo")],
        ["handback", report],
        ["host handoff", projected.handoff?.body ?? ""],
        ["PR comment", findingsComment([privateJudged])],
        ["review reason", disclosure([privateJudged])],
        ["host failure", JSON.stringify(reasonProjected)],
      ];
      for (const [label, text] of outputs)
        assert(
          !text.includes(privateClaim) && text.includes(WITHHELD),
          `${label} withholds unsafe unproven text instead of publishing it`,
        );
    });
    dir.cleanup();
  };
  const zeroWidth = String.fromCharCode(0x200b);
  const address = ["10", "0", "0", "1"].join(".");
  await check(`private host ${address}`, []);
  await check(`private host ${address.replace(".", `.${zeroWidth}`)}`, []);
  const term = ["example", "private", "host"].join("-");
  await check(`see ${term}`, [term]);
  await check(`see ${term.slice(0, 7)}${zeroWidth}${term.slice(7)}`, [term]);
}

{
  // A repository path is safe before projection, but its normalized spelling can be denylisted.
  const dir = tempDir();
  const term = ["example", "private", "host"].join("-");
  const normalizedTerm = ["<repo>", "/", term].join("");
  const privateClaim = ["/", "repo", "/", term].join("");
  const privateRow = { ...row, claim: privateClaim };
  const privateReview = {
    ...reviewStep,
    outcome: { ...reviewStep.outcome, directUnproven: [privateRow] },
  } as unknown as Step;
  const report = handbackBody(7, {
    needed: "review done",
    branch: "lean/issue-7",
    pr: { kind: "none" },
    steps: [privateReview],
  });
  const hostStep = {
    key: "7:handback:0",
    state: "handback",
    startedAt: 3,
    endedAt: 4,
    outcome: { kind: "done", posted: false, channel: "host", report },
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
    steps: [privateReview, hostStep],
  };
  await withEnv(pinned(dir.dir, [normalizedTerm]).env, async () => {
    const projected = JSON.stringify(leanIssueResult(run, 10, "/repo"));
    assert(
      !projected.includes(normalizedTerm) && projected.includes(WITHHELD),
      "the host projection withholds text refused after path normalization",
    );
  });
  dir.cleanup();
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-unproven-public");
