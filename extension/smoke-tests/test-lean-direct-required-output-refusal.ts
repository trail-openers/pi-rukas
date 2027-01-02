#!/usr/bin/env bun
import type { DirectStepDeps } from "../src/lean-direct-deps.ts";
import { directDeps } from "../src/lean-direct-handler.ts";
import { runDirectAttempt } from "../src/lean-direct-step.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { assertRunFile, createRun } from "../src/lean/state.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const declaration = ["Gate table"];
let seenDeclaration = false;
let seenPrompt = "";
let dispatchCount = 0;
const dispatch: DirectStepDeps["dispatch"] = async (spec) => {
  dispatchCount++;
  seenDeclaration = JSON.stringify(spec.requiredOutputs) === JSON.stringify(declaration);
  seenPrompt = spec.prompt;
  const result: DispatchResult = {
    role: "developer",
    ok: true,
    text: "Task complete\n\n## Other\ncontent",
    toolUses: [],
    ms: 1,
    exitCode: 0,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      cost: 0,
      turns: 1,
    },
  };
  return result;
};
const deps: DirectStepDeps = {
  dispatch,
  exec: (async () => ({
    stdout: "0".repeat(40),
    stderr: "",
    code: 0,
  })) as DirectStepDeps["exec"],
  configure: async () => ({ verify: {} }),
  arm: () => ({ opts: {}, fired: () => undefined }),
  buildAttempts: 0,
  maxBuildAttempts: 1,
  ensureTree: async () => ({ wt: "/tmp", linked: [] }),
  requiredOutputs: declaration,
};
const ctx = {
  repoRoot: "/tmp",
  issue: 2945,
  exec: deps.exec,
  now: () => 1000,
  run: {
    branch: "lean/issue-2945",
    baseSha: "0".repeat(40),
    deadlineMs: undefined,
    counters: { buildAttempts: 0 },
  },
} as HandlerCtx;
const verdict = await runDirectAttempt(ctx, deps, "/tmp", "0".repeat(40), {
  problem: "test",
  criteria: [],
  size: "S",
});
assert(
  directDeps(true, "/tmp", ctx).workCycleTrust === true,
  "the direct step carries the headless trust stamp for continuations",
);
assert(seenDeclaration, "the lean developer dispatch carries the declaration");
assert(dispatchCount === 2, "a missing first report still reaches the finisher recovery child");
assert(
  seenPrompt.includes("## Gate table"),
  "the lean developer brief carries the fixed section contract",
);
assert(
  verdict.kind === "fell-through",
  "a missing declared section falls through instead of delivering",
);
assert(
  verdict.missingRequiredOutputs?.includes("Gate table"),
  "the step verdict names the missing item",
);
assert(verdict.reason?.includes("Gate table"), "the fall-through reason names the missing item");
assert(
  verdict.dispatches?.[0]?.requiredOutputIncomplete === true,
  "the step's dispatch row records the incomplete report",
);

const failedChild = await runDirectAttempt(
  ctx,
  {
    ...deps,
    dispatch: async () => {
      throw new Error("child failed before a report");
    },
  },
  "/tmp",
  "0".repeat(40),
  { problem: "test", criteria: [], size: "S" },
);
assert(
  failedChild.kind === "fell-through" &&
    failedChild.dispatches?.length === 2 &&
    failedChild.dispatches.every((row) => row.requiredOutputIncomplete === true),
  "a child error still produces a required-output verdict row",
);

let invalidDispatches = 0;
let invalidError: unknown;
try {
  await runDirectAttempt(
    ctx,
    {
      ...deps,
      requiredOutputs: [""],
      dispatch: async (spec) => {
        invalidDispatches++;
        return dispatch(spec);
      },
    },
    "/tmp",
    "0".repeat(40),
    { problem: "test", criteria: [], size: "S" },
  );
} catch (err) {
  invalidError = err;
}
assert(invalidError instanceof Error, "an invalid declaration is refused at the direct boundary");
assert(invalidDispatches === 0, "validation happens before the child seam is called");

const seed = {
  schema: 1,
  issue: 2945,
  version: "test",
  models: {},
  baseSha: "0".repeat(40),
  branch: "lean/issue-2945",
  state: "direct",
  counters: { buildAttempts: 0, reviewDone: false, draft: false },
  steps: [
    {
      key: "2945:direct:0",
      state: "direct",
      startedAt: 1,
      outcome: { kind: "fell-through", missingRequiredOutputs: ["Gate table"] },
    },
  ],
};
assert(
  assertRunFile(seed, "test").steps[0]?.outcome?.missingRequiredOutputs?.[0] === "Gate table",
  "the loader retains a direct step's missing items",
);
let refused = false;
try {
  assertRunFile(
    {
      ...seed,
      steps: [
        {
          ...seed.steps[0],
          state: "ready",
          key: "2945:ready:0",
          outcome: { kind: "ok", missingRequiredOutputs: ["Gate table"] },
        },
      ],
    },
    "test",
  );
} catch {
  refused = true;
}
assert(refused, "the loader refuses missing-item evidence on a state that did not produce it");

const run = createRun({
  issue: 2945,
  version: "test",
  models: {},
  baseSha: "0".repeat(40),
  branch: "lean/issue-2945",
  requiredOutputs: declaration,
});
assert(assertRunFile(run, "test").requiredOutputs?.[0] === "Gate table", "the run declaration survives the state loader");
let invalidRun = false;
try {
  assertRunFile({ ...run, requiredOutputs: [] }, "test");
} catch {
  invalidRun = true;
}
assert(invalidRun, "the state loader refuses an empty run declaration");

process.exit(exit);
