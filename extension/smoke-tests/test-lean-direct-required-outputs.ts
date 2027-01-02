#!/usr/bin/env bun
import type { DirectStepDeps } from "../src/lean-direct-deps.ts";
/** A lean direct step cannot deliver a developer report with a missing section. */
import { runDirectAttempt } from "../src/lean-direct-step.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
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
const dispatch: DirectStepDeps["dispatch"] = async (spec) => {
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
  exec: (async () => ({ stdout: "0".repeat(40), stderr: "", code: 0 })) as DirectStepDeps["exec"],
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
  run: { branch: "lean/issue-2945", baseSha: "0".repeat(40), deadlineMs: 1000 },
} as HandlerCtx;
const verdict = await runDirectAttempt(ctx, deps, "/tmp", "0".repeat(40), {
  problem: "test",
  criteria: [],
  size: "S",
});
assert(seenDeclaration, "the lean developer dispatch carries the declaration");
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
process.exit(exit);
