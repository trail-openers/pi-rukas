#!/usr/bin/env bun
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { ciFailure } from "../src/lean-direct-ci-failure.ts";
import { directRepairVisit, runDirectRepair } from "../src/lean-direct-repair.ts";
import { MAX_BUILD_ATTEMPTS, next } from "../src/lean/machine.ts";
import { outcomeProblem } from "../src/lean/state-outcome.ts";
import type { Outcome, Step } from "../src/lean/state.ts";
import {
  SWITCH,
  certificate,
  directStep,
  publishStep,
  repairRepo,
  reviewStep,
  routingRun,
  spec,
} from "./lib/lean-repair-fixture.ts";
import { result } from "./lib/lean-review-fixtures.ts";

process.env[SWITCH] = "1";

{
  const outcome = certificate(["finding-remaining"]);
  // A check that failed at the head buys one by the same count; any other red `ci` hands back.
  const atCi = (built: number) => ({
    ...routingRun([directStep(), publishStep(), reviewStep(outcome)], built),
    state: "ci" as const,
  });
  const failed: Outcome = { kind: "red", reason: "checks not passing: smoke", ciFailed: true };
  assert.equal(outcomeProblem(failed, "ci"), undefined);
  assert.notEqual(outcomeProblem(failed, "review"), undefined);
  const mended = next(atCi(1), failed);
  assert.equal(mended.state, "direct");
  assert.equal(mended.counters.buildAttempts, 2);
  assert.equal(mended.counters.reviewDone, false);
  assert.equal(next(atCi(MAX_BUILD_ATTEMPTS), failed).state, "handback");
  assert.equal(next(atCi(1), { kind: "red", reason: "no checks" }).state, "handback");
  delete process.env[SWITCH];
  assert.equal(next(atCi(1), failed).state, "handback");
  process.env[SWITCH] = "1";
  console.log("✓ only a check that failed at the head buys a repair, by the shared count");
}

// A red CI buys a repair too, and every repair is told what CI says against the delivered head.
{
  const { repoRoot, delivered, ctx, deps, direct } = repairRepo();
  try {
    const red: Step = {
      key: "7:ci:0",
      state: "ci",
      startedAt: 3,
      outcome: { kind: "red", reason: "checks not passing: smoke (3)", ciFailed: true },
    };
    const last = ctx.steps[2] as Step;
    const visit = directRepairVisit([direct, red, last], ctx.stepKey);
    assert(visit !== undefined && visit.rows.length === 0);
    assert.equal(visit.head, delivered);
    const older = { ...red, outcome: { kind: "red", reason: "checks not passing: smoke (3)" } };
    assert.equal(directRepairVisit([direct, older, last], ctx.stepKey), undefined);
    let brief = "";
    let asked = "";
    deps.ciFailure = async (head) => {
      asked = head;
      return "CEILING: 121s a.test.ts (ceiling 30s)";
    };
    deps.dispatch = async (child) => {
      brief = child.prompt;
      return result({ role: "developer", text: "done" });
    };
    await runDirectRepair(ctx, deps, visit, { spec, body: "" });
    assert.equal(asked, delivered);
    assert.match(brief, /CI is red at this head[\s\S]*smoke \(3\)[\s\S]*CEILING: 121s/);
    assert.doesNotMatch(brief, /Proven findings/);
    const reviewed = directRepairVisit(ctx.steps, ctx.stepKey);
    assert(reviewed !== undefined);
    await runDirectRepair(ctx, deps, reviewed, { spec, body: "" });
    assert.match(brief, /Proven findings[\s\S]*CEILING: 121s/);
    deps.ciFailure = async () => "";
    await runDirectRepair(ctx, deps, reviewed, { spec, body: "" });
    assert.doesNotMatch(brief, /CI is red/);
    console.log("✓ a red CI buys a repair, and a repair's brief holds what CI says");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

// The CI log is read for its failure and marker lines and its end, without gh's line prefix.
{
  const line = (text: string) => `smoke (3)\tTests\t2027-01-01T14:47:26.7355313Z ${text}`;
  const log = [
    line("CEILING: 121s a.test.ts (ceiling 30s)"),
    ...Array.from({ length: 200 }, (_, i) => line(`passed ${String(i)}`)),
    line("FAILED: 1 test(s)"),
  ].join("\n");
  const gh = async (cmd: string) =>
    cmd.startsWith("gh run list") ? '[{"databaseId":5},{"databaseId":"x; rm"}]' : log;
  const said = await ciFailure(gh, "a".repeat(40));
  assert(said.startsWith("CEILING: 121s a.test.ts") && said.endsWith("FAILED: 1 test(s)"), said);
  assert(!said.includes("passed 3\n") && !said.includes("2027-01-01T"), said);
  assert.equal(await ciFailure(async () => "[]", "a".repeat(40)), "");
  const broken = async (): Promise<string> => {
    throw new Error("HTTP 502");
  };
  assert.equal(await ciFailure(broken, "a".repeat(40)), "");
  console.log("✓ the CI log is cut to what failed, and an unread one says nothing");
}
