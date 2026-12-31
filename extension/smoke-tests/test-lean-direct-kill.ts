#!/usr/bin/env bun
/**
 * A kill between the direct step's two children stops the visit there.
 *
 * The fixture drives the real engine, direct handler and fold over a real worktree. The first fake
 * child leaves a source edit and then aborts the run; the second turn is only there to make a
 * finisher dispatch visible if the step wrongly continues.
 */
import { ON_ISSUE, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { spawnGit } from "./lib/lean-direct-git.ts";

const { assert, failures } = makeAssert();
const controller = new AbortController();
let dispatchedSignal: AbortSignal | undefined;
const ran = await runDirectCase({
  turns: [
    { writes: { "src/first.ts": "export const first = 1;\n" } },
    { writes: { "src/finisher.ts": "export const finisher = 1;\n" } },
  ],
  directFirst: true,
  signal: controller.signal,
  onDispatch: (dispatch, signal) => {
    dispatchedSignal = signal;
    if (dispatch === 1) controller.abort();
  },
});
try {
  assert(
    ran.prompts.length === 1,
    `a kill after the first child buys no finisher (${String(ran.prompts.length)} dispatches)`,
  );
  assert(
    dispatchedSignal?.aborted === true,
    "the running child receives the run's abort signal",
  );
  const base = spawnGit(ran.repoRoot, "rev-parse", "main");
  assert(
    ran.head === base,
    `a killed visit does not fold its work (${ran.head === base ? "head unchanged" : "head moved"})`,
  );
  const kept = spawnGit(ran.wt, "for-each-ref", "refs/pi-rukas/lean-keep");
  assert(
    kept.includes(`lean-${String(ON_ISSUE)}`),
    "a killed visit keeps its interrupted-work marker for the next run",
  );
} finally {
  ran.repository.dispose();
}

console.log(failures() === 0 ? "✓ test-lean-direct-kill" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
