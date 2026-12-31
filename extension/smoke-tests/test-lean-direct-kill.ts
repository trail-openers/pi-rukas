#!/usr/bin/env bun
/**
 * A kill between the direct step's two children stops the visit there.
 *
 * The fixture drives the real engine, direct handler and fold over a real worktree. The first fake
 * child leaves a source edit and then aborts the run; the second turn is only there to make a
 * finisher dispatch visible if the step wrongly continues.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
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

// A kill while `lostWork` is reading must not let the old visit restore its ref over a restarted
// run's untracked file. The fixture writes that file at the exact read where the kill lands.
{
  const controller = new AbortController();
  let killedDuringLostWork = false;
  const restarted = await runDirectCase({
    turns: [
      { writes: { "src/first.ts": "export const first = 1;\n" } },
      { dies: { killCause: "cut" }, git: [["stash", "-u"]] },
    ],
    directFirst: true,
    signal: controller.signal,
    onExec: (_cmd, o) => {
      const argv = o?.argv as string[] | undefined;
      if (
        !killedDuringLostWork &&
        argv?.includes("diff") &&
        argv.some((arg) => arg.includes("lean-keep"))
      ) {
        killedDuringLostWork = true;
        controller.abort();
        writeFileSync(path.join(o?.cwd as string, "restarted.txt"), "new run\n");
      }
    },
  });
  try {
    assert(killedDuringLostWork, "the fixture reached the saved-work read");
    assert(
      spawnGit(restarted.wt, "status", "--porcelain").includes("restarted.txt"),
      "a kill during lostWork does not restore the old visit over the restarted tree",
    );
  } finally {
    restarted.repository.dispose();
  }
}

// The same rule applies while `handOver` is reading the first child's commit: a kill there must
// prevent the soft reset and the finisher, rather than letting the old visit prepare its ref.
{
  const controller = new AbortController();
  let killedDuringHandover = false;
  const restarted = await runDirectCase({
    turns: [{ committed: { "src/first.ts": "export const first = 1;\n" } }, {}],
    directFirst: true,
    signal: controller.signal,
    onExec: (_cmd, o) => {
      const argv = o?.argv as string[] | undefined;
      if (
        !killedDuringHandover &&
        argv?.includes("merge-base") &&
        argv.includes("--is-ancestor")
      ) {
        killedDuringHandover = true;
        controller.abort();
        writeFileSync(path.join(o?.cwd as string, "restarted.txt"), "new run\n");
      }
    },
  });
  try {
    const base = spawnGit(restarted.repoRoot, "rev-parse", "main");
    assert(killedDuringHandover, "the fixture reached the handover ancestry read");
    assert(restarted.prompts.length === 1, "a kill during handover buys no finisher");
    assert(
      spawnGit(restarted.wt, "rev-parse", "HEAD") !== base,
      "a kill during handover does not reset the first child's commit",
    );
  } finally {
    restarted.repository.dispose();
  }
}

console.log(failures() === 0 ? "✓ test-lean-direct-kill" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
