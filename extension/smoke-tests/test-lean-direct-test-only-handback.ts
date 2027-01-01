#!/usr/bin/env bun
/** A test-only direct attempt folds once and hands back after its first developer dispatch. */
import { readFileSync } from "node:fs";
import nodePath from "node:path";
import {
  buildDirectFellCause,
  directFellCauseField,
  directFellCauseProblem,
  directFellCauseSentence,
} from "../src/lean-direct-fell-cause.ts";
import { directGateFixPrompt } from "../src/lean-direct-gate-fix-prompt.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import {
  DirectTestOnlyFoldError,
  directTestOnlyFold,
} from "../src/lean-direct-test-only.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const path = "tests/existing.test.sh";
const ran = await withEnv(
  { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" },
  () =>
    runDirectCase({
      turns: [{ writes: { [path]: "#!/bin/sh\nexit 0\n" } }],
      directFirst: true,
      maxChildren: 3,
      baseFiles: { [path]: "#!/bin/sh\nexit 1\n" },
    }),
);

try {
  const direct = ran.result.run.steps.find((step) => step.state === "direct");
  const handback = ran.result.run.steps.find((step) => step.state === "handback");
  const outcome = direct?.outcome;
  assert(
    outcome?.kind === "fell-through" &&
      outcome.directFellCause?.revertedTestPaths?.includes(path) === true,
    `(AC1/AC3) the real fold records the reverted test path (${JSON.stringify(outcome)})`,
  );
  assert(
    ran.prompts.length === 1,
    `(AC1/AC3) the run ends after one developer dispatch (${String(ran.prompts.length)})`,
  );
  assert(
    handback?.outcome?.report?.includes(path) === true,
    `(AC3) the handback names the reverted path (${handback?.outcome?.report ?? "no report"})`,
  );
  assert(
    ran.head === ran.result.run.baseSha &&
      readFileSync(nodePath.join(ran.wt, path), "utf8") === "#!/bin/sh\nexit 1\n",
    "(AC2) the real fold restores the pre-existing test instead of committing the developer's edit",
  );
} finally {
  ran.repository.dispose();
}

{
  let diffReads = 0;
  const disagreement = await withEnv(
    { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" },
    () =>
      runDirectCase({
        turns: [
          {
            writes: {
              [path]: "changed\n",
              "src/kept.ts": "export const kept = true;\n",
            },
          },
        ],
        directFirst: true,
        maxChildren: 3,
        baseFiles: {
          [path]: "base\n",
          "src/kept.ts": "export const kept = false;\n",
        },
        directExec: (async (
          cmd: string,
          o?: Parameters<DirectStepDeps["exec"]>[1],
        ) => {
          if (cmd === "git" && o?.argv?.includes("--no-renames")) {
            diffReads++;
            if (diffReads === 1) return { stdout: `${path}\0` };
          }
          return gitExec(cmd, { ...(o ?? {}) });
        }) as never,
      }),
  );
  try {
    const direct = disagreement.result.run.steps.find((step) => step.state === "direct");
    assert(
      direct?.outcome?.kind === "delivered" &&
        direct.outcome.directHead !== disagreement.result.run.baseSha &&
        disagreement.result.run.steps.some((step) => step.state === "review"),
      `(AC2) an early fold that kept source goes through the delivered-head gate (${JSON.stringify(direct?.outcome)})`,
    );
  } finally {
    disagreement.repository.dispose();
  }
}

const mixedPaths = buildDirectFellCause({
  arm: "kept-nothing",
  report: {
    files: [],
    restored: [],
    reverted: ["tests/good.test.sh", "tests/bad\nname.test.sh"],
    removed: [],
    deleted: [],
  },
  nonTestFilesChanged: 0,
});
assert(
  mixedPaths.revertedTestPaths?.includes("tests/good.test.sh") === true &&
    directFellCauseProblem(mixedPaths) === undefined &&
    directFellCauseSentence(mixedPaths).includes("tests/good.test.sh"),
  "(AC1) one unrecordable path does not erase the valid reverted test path",
);

const reverted = Array.from({ length: 30 }, (_, i) => `tests/t${String(i)}.test.sh`);
const cause = buildDirectFellCause({
  arm: "kept-nothing",
  report: { files: [], restored: [], reverted, removed: [], deleted: [] },
  nonTestFilesChanged: 0,
});
assert(
  cause.revertedTestPaths?.length === 25 &&
    cause.revertedTestPathsTruncated === true &&
    cause.revertedTestPathCount === 30 &&
    directFellCauseProblem(cause) === undefined &&
    directFellCauseField({ directFellCause: cause }).directFellCause?.revertedTestPathCount === 30 &&
    directFellCauseSentence(cause).includes("(+5 more)"),
  "(AC1) the reverted-path cause is capped, validated and rebuilt without losing its count",
);

// A project-protected path is not a test merely because the fold reverted it too.
const mixed = await withEnv(
  { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" },
  () =>
    runDirectCase({
      turns: [{ writes: { [path]: "changed\n", ".github/workflows/ci.yml": "changed\n" } }],
      directFirst: true,
      maxChildren: 3,
      baseFiles: { [path]: "base\n" },
    }),
);
try {
  const outcome = mixed.result.run.steps.find((step) => step.state === "direct")?.outcome;
  assert(
    outcome?.kind === "fell-through" &&
      JSON.stringify(outcome.directFellCause?.revertedTestPaths) === JSON.stringify([path]),
    `(AC1/AC2) a protected non-test path stays out of the reverted-test cause (${JSON.stringify(outcome)})`,
  );
} finally {
  mixed.repository.dispose();
}

const fixBrief = directGateFixPrompt({
  issue: 7,
  worktree: "/wt",
  head: "a".repeat(40),
  ids: [path],
  truncated: false,
  reason: "red",
});
assert(
  fixBrief.includes("Do not edit, delete or rename any test file"),
  "(AC2) the gate-fix brief does not ask the child to ship test edits",
);

// A fold failure is not a failed change-set read: the step must not buy a finisher after it.
{
  const original = new Error("fold failed");
  let caught: unknown;
  try {
    await directTestOnlyFold({
      exec: (async (_cmd: string, opts?: { argv?: string[] }) => ({
        stdout: opts?.argv?.includes("--no-renames")
          ? "tests/existing.test.sh\0"
          : "",
      })) as never,
      wt: "/wt",
      headBefore: "a".repeat(40),
      verify: {},
      fold: async () => {
        throw original;
      },
    });
  } catch (err) {
    caught = err;
  }
  assert(
    caught instanceof DirectTestOnlyFoldError && caught.original === original,
    "(AC1) an immediate fold error stays distinct from a change-set read error",
  );
}

if (failures() !== 0) process.exit(1);
console.log("✓ test-lean-direct-test-only-handback");
