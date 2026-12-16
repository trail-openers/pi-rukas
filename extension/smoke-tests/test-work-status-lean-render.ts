#!/usr/bin/env bun
/**
 * Smoke test for /work-status — the lean-record renderer.
 *
 * `renderLeanStatus` is the operator's whole view of a lean run: the state
 * badge, the reason the run ended with, the exit code it stamped, and one row
 * per step. It is pure over the record, so every branch below is the shipped
 * function over a record built by the engine's own `createRun`.
 */

import type { LeanRun, LeanState } from "../src/lean/state.ts";
import { createRun } from "../src/lean/state.ts";
import { renderLeanStatus } from "../src/work-status.ts";

let exit = 0;
function assert(cond: boolean, msg: string, actual?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${actual !== undefined ? ` (got ${JSON.stringify(actual)})` : ""}`);
    exit = 1;
  }
}

const BASE_SHA = "0123456789abcdef0123456789abcdef01234567";

function record(issue: number, over: Partial<LeanRun> = {}): LeanRun {
  return {
    ...createRun({
      issue,
      version: "test",
      models: {},
      baseSha: BASE_SHA,
      branch: `feature/issue-${issue}`,
    }),
    ...over,
  };
}

const step = (
  issue: number,
  state: LeanState,
  outcome: { kind: string; reason?: string; message?: string } | undefined,
  endedAt: number | undefined,
): LeanRun["steps"][number] => ({
  key: `${issue}:${state}:0`,
  state,
  startedAt: 1_000,
  ...(endedAt === undefined ? {} : { endedAt }),
  ...(outcome === undefined ? {} : { outcome: outcome as LeanRun["steps"][number]["outcome"] }),
});

// 1. A landed run: badge, branch, reason, code, base, steps, state-file path.
{
  const run = record(11, {
    state: "landed",
    baseRef: "origin/main",
    result: { code: 0, reason: "merged and the issue closed" },
    steps: [step(11, "ready", { kind: "ok" }, 2_000), step(11, "land", { kind: "ok" }, 9_000)],
  });
  const out = renderLeanStatus(run, "/repo");
  const lines = out.split("\n");
  assert(
    lines[0] === "/work #11 — LANDED",
    "a terminal state renders as its upper-case badge",
    lines[0],
  );
  assert(out.includes("branch: feature/issue-11"), "the branch is named");
  assert(out.includes("reason: merged and the issue closed"), "the result reason is shown");
  assert(out.includes("exit code: 0"), "the run's own exit code is shown");
  assert(out.includes("base: 0123456789ab (origin/main)"), "base renders 12 chars with its ref");
  assert(out.includes("  11:ready:0"), "each step's key renders");
  assert(out.includes("  11:land:0"), "every step gets a row");
  assert(out.includes("state file: /repo/.pi/lean-state/11.json"), "the file is named", out);
}

// 2. A handed-back run: terminal states shout, and the exit code is the record's.
{
  const run = record(12, {
    state: "handed-back",
    result: { code: 10, reason: "round-cap at review" },
  });
  const out = renderLeanStatus(run, "/repo");
  assert(out.includes("/work #12 — HANDED-BACK"), "a terminal badge is shouted", out);
  assert(out.includes("reason: round-cap at review"), "the handback reason is shown");
  assert(out.includes("exit code: 10"), "the handback code is shown");
}

// 2b. A mid-drive state keeps its name unshouted — the badge says whether a
// run answered, and a write-ahead left by a kill is not an answer.
{
  const run = record(120, { state: "direct" });
  const out = renderLeanStatus(run, "/repo");
  assert(out.includes("/work #120 — direct"), "a non-terminal badge is NOT shouted", out);
}

// 3. The reason falls back to the newest step's own words.
{
  const run = record(13, {
    state: "handed-back",
    steps: [
      step(13, "ready", { kind: "ok" }, 2_000),
      step(13, "direct", { kind: "fail", reason: "the build never started" }, 4_000),
    ],
  });
  const out = renderLeanStatus(run, "/repo");
  assert(
    out.includes("reason: the build never started"),
    "with no result.reason the newest step's reason carries",
    out,
  );
}

// 4. A blank stored reason does not shadow the step's words, and prints nothing.
{
  const run = record(14, {
    state: "not-ready",
    result: { code: 11, reason: "   " },
  });
  const out = renderLeanStatus(run, "/repo");
  assert(!out.includes("reason:"), "a whitespace-only reason prints no reason line", out);
}

// 5. A long reason is clipped, not wrapped across the report.
{
  const run = record(15, {
    state: "handed-back",
    result: { code: 10, reason: "x".repeat(400) },
  });
  const out = renderLeanStatus(run, "/repo");
  assert(out.includes(`${"x".repeat(300)}\n`) || out.split("\n").some((l) => /^  reason: x{300}$/.test(l)), "the reason line is clipped to 300 characters", out.slice(0, 400));
  assert(!out.includes(`${"x".repeat(301)}`), "nothing beyond the clip renders");
}

// 6. A step with no outcome says so, and an unfinished step counts from now.
{
  const run = record(16, {
    state: "handed-back",
    steps: [step(16, "review", undefined, undefined)],
  });
  const out = renderLeanStatus(run, "/repo");
  assert(out.includes("(no outcome)"), "an outcome-less step is marked, not blank", out);
  assert(out.includes("running"), "a step with no end renders as running", out);
}

// 7. No steps at all: no empty steps header.
{
  const run = record(17, { state: "not-ready", result: { code: 11, reason: "setup" } });
  const out = renderLeanStatus(run, "/repo");
  assert(!out.includes("steps:"), "a run with no steps prints no steps header", out);
}

// 8. No baseRef: the base renders bare.
{
  const run = record(18, { state: "landed", result: { code: 0, reason: "done" } });
  const out = renderLeanStatus(run, "/repo");
  assert(out.includes(`base: ${BASE_SHA.slice(0, 12)}\n`) || out.split("\n").some((l) => l === `  base: ${BASE_SHA.slice(0, 12)}`), "without baseRef the base renders with no parens", out);
}

console.log(exit === 0 ? "\nAll /work-status render checks passed." : "\nFAILED");
process.exit(exit);
