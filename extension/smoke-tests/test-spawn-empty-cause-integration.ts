#!/usr/bin/env bun
/** Offline integration contracts for dispatches that end without an answer. */

import { spawn } from "node:child_process";
import { startBatch, startJob } from "../src/async-jobs.ts";
import { formatSingleReport } from "../src/async-jobs-report.ts";
import { dispatchCore } from "../src/dispatch.ts";
import {
  dispatchCauseText,
  dispatchResultForError,
  noChildStartedResult,
} from "../src/dispatch-empty-cause.ts";
import { formatRow } from "../src/dispatch-deck-rows.ts";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { formatLine } from "../src/lifecycle-scrollback.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import { dispatchUsageRow } from "../src/lean/step-budget.ts";
import { INITIAL_COUNTERS, type LeanRun } from "../src/lean/state.ts";
import { emptyRunningState } from "../src/progress.ts";
import { spawnSpecialist } from "../src/spawn.ts";
import { recordSpawnChild, runSpawnSpecialist } from "../src/spawn-start.ts";
import type { DispatchResult } from "../src/types.ts";
import { withEnv } from "./lib/env-scope.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

function result(over: Partial<DispatchResult> = {}): DispatchResult {
  return { role: "developer", ok: false, text: "", toolUses: [], ms: 1, exitCode: null, ...over };
}

async function rejectionResult(
  promise: Promise<DispatchResult>,
): Promise<{ rejected: boolean; result?: DispatchResult }> {
  try {
    await promise;
    return { rejected: false };
  } catch (err) {
    return { rejected: true, result: dispatchResultForError(err) };
  }
}

const offline = { PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1", PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" };
let thrownProgressCause: string | undefined;
const thrownSpawn = await rejectionResult(
  withEnv(offline, () =>
    spawnSpecialist(
      { role: "developer", prompt: "offline" },
      {
        spawnFn: () => {
          throw new Error("spawn ENOENT");
        },
        onProgress: (state) => {
          thrownProgressCause = state.cause;
        },
      },
    ),
  ),
);
assert(thrownSpawn.rejected, "a fake spawn throw keeps its rejection contract");
assert(thrownSpawn.result?.cause === "no-child-started", "a pre-pid spawn throw is classified as no child started");
assert(thrownSpawn.result?.exitCode === null, "a pre-pid spawn throw has no invented exit status");
assert(thrownProgressCause?.includes("no child started") === true, "the refusal reaches live deck state");

const postSpawnFailure = await rejectionResult(
  withEnv(offline, () =>
    runSpawnSpecialist(
      { role: "developer", prompt: "offline" },
      {},
      async (_spec, _opts, state) => {
        const child = spawn("sh", ["-c", "sleep 30"], { stdio: ["pipe", "pipe", "pipe"] });
        recordSpawnChild(state, child, false);
        throw new Error("post-spawn setup failed");
      },
    ),
  ),
);
assert(postSpawnFailure.rejected, "a post-spawn setup failure keeps its rejection contract");
assert(postSpawnFailure.result?.started === true, "a post-spawn rejection retains pid evidence");
assert(postSpawnFailure.result?.cause === "ran-without-output", "a post-spawn rejection keeps its own cause");
assert(postSpawnFailure.result?.exitCode === null, "a post-spawn rejection invents no exit status");

const genericThrow = await rejectionResult(
  withEnv(offline, () =>
    spawnSpecialist(
      { role: "developer", prompt: "offline" },
      {
        spawnFn: () => {
          throw new Error("disk exploded before spawn");
        },
      },
    ),
  ),
);
assert(genericThrow.result?.cause === "no-child-started", "any pre-pid throw carries a closed cause");
assert(genericThrow.result?.causeReason === "spawn-refused", "an unrecognised pre-pid throw is spawn refused");
assert(genericThrow.result?.causeDetail?.includes("disk exploded") === true, "the refusal keeps its bounded detail");

const asyncSpawnFailure = await withEnv(offline, () =>
  spawnSpecialist(
    { role: "developer", prompt: "offline" },
    {
      spawnFn: (_command, _args, options) =>
        spawn("/definitely-not-a-real-pi-binary-2942", [], options),
    },
  ),
);
assert(asyncSpawnFailure.started === false, "an asynchronous spawn error has no pid");
assert(asyncSpawnFailure.cause === "no-child-started", "an asynchronous spawn error is no child started");
assert(asyncSpawnFailure.exitCode === null, "an asynchronous spawn error publishes no status");
assert(asyncSpawnFailure.causeDetail?.includes("ENOENT") === true, "the asynchronous refusal keeps its cause detail");

const forbiddenSpawn = await rejectionResult(
  withEnv(
    { PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1", PI_ENSEMBLE_ALLOW_LIVE_SPAWN: undefined },
    () => spawnSpecialist({ role: "developer", prompt: "offline" }, { spawnFn: () => {
      throw new Error("must not be called");
    } }),
  ),
);
assert(forbiddenSpawn.result?.causeReason === "live-spawn-forbidden", "the live-spawn guard has its own reason");

const preflightCauses = await withEnv(offline, async () => {
  const refuse = (message: string) =>
    spawnSpecialist(
      { role: "developer", prompt: "offline" },
      {
        preflightFn: () => {
          throw new Error(message);
        },
        spawnFn: () => {
          throw new Error("the child must not be spawned");
        },
      },
    );
  return [
    await rejectionResult(refuse("child-guards extension unavailable")),
    await rejectionResult(refuse("preflight failed")),
  ];
});
assert(preflightCauses[0]?.result?.causeReason === "guard-companion-missing", "a missing guard companion is named");
assert(preflightCauses[1]?.result?.causeReason === "preflight-failure", "a preflight failure is named");

const silentChild = await withEnv(offline, () =>
  spawnSpecialist(
    { role: "developer", prompt: "offline" },
    { spawnFn: (_command, _args, options) => spawn("true", [], options) },
  ),
);
assert(silentChild.started === true, "a real child records that it started");
assert(silentChild.cause === "ran-without-output", "a real silent child reports that it ran");
assert(silentChild.exitCode === 0, "the silent child keeps its real zero status");

const exitedSilently = await withEnv(offline, () =>
  spawnSpecialist(
    { role: "developer", prompt: "offline" },
    { spawnFn: (_command, _args, options) => spawn("sh", ["-c", "exit 2"], options) },
  ),
);
assert(exitedSilently.cause === "child-exited-with-status", "a real non-zero exit has its own cause");
assert(exitedSilently.exitCode === 2, "the real non-zero status is preserved");

const signaledSilently = await withEnv(offline, () =>
  spawnSpecialist(
    { role: "developer", prompt: "offline" },
    { spawnFn: (_command, _args, options) => spawn("sh", ["-c", "kill -TERM $$"], options) },
  ),
);
assert(signaledSilently.cause === "child-killed-by-signal", "a real signal has its own cause");
assert(signaledSilently.terminal?.kind === "signal", "the real signal is recorded");

const abortController = new AbortController();
abortController.abort();
const abortedDispatch = await dispatchCore(
  { sendUserMessage: () => undefined },
  { role: "developer", prompt: "offline" },
  { signal: abortController.signal },
);
assert(abortedDispatch.cause === "no-child-started", "the already-aborted dispatch has a no-child cause");
assert(abortedDispatch.exitCode === null && abortedDispatch.killCause === "abort", "the abort arm publishes no invented 137");
assert(formatSingleReport("job", "developer", abortedDispatch).includes("no child started"), "the abort report names its cause");

const rejectedReports: string[] = [];
startJob(
  { sendUserMessage: (content: string) => rejectedReports.push(content) } as never,
  {
    label: "developer",
    role: "developer",
    work: async () => {
      throw new Error("spawn ENOENT");
    },
  },
);
await new Promise((resolve) => setTimeout(resolve, 50));
assert(rejectedReports.some((message) => message.includes("no child started")), "a rejected job report names its cause");

const batchReports: string[] = [];
startBatch(
  { sendUserMessage: (content: string) => batchReports.push(content) } as never,
  {
    batchLabel: "empty-batch",
    members: [{
      label: "developer",
      role: "developer",
      work: async () => {
        throw new Error("spawn ENOENT");
      },
    }],
  },
);
await new Promise((resolve) => setTimeout(resolve, 50));
assert(batchReports.some((message) => message.includes("cause: no child started")), "a rejected batch member names its cause");

const driverHandle = startJob(
  { sendUserMessage: () => undefined } as never,
  {
    label: "driver-refusal",
    role: "developer",
    ownerKind: "driver",
    work: async () => {
      throw new Error("spawn ENOENT");
    },
  },
);
const driverRefusal = await rejectionResult(driverHandle.completion);
assert(driverRefusal.rejected && driverRefusal.result?.cause === "no-child-started", "a driver rejection keeps its own cause");

const legacyHandle = startJob(
  { sendUserMessage: () => undefined } as never,
  { label: "driver-legacy-empty", role: "developer", ownerKind: "driver", work: async () => result() },
);
const legacyEmpty = await legacyHandle.completion;
assert(legacyEmpty.cause === "no-child-started" && legacyEmpty.exitCode === null, "a legacy empty caller result gets a closed cause");

const noChild = noChildStartedResult("developer", new Error("spawn ENOENT"), 1);
const driverEmptyReports: string[] = [];
startJob(
  { sendUserMessage: (content: string) => driverEmptyReports.push(content) } as never,
  {
    label: "driver-empty",
    role: "developer",
    reportKind: "driver",
    work: async () => noChild,
  },
);
await new Promise((resolve) => setTimeout(resolve, 50));
assert(
  driverEmptyReports.some((message) => message.includes("no child started")),
  "a completed driver report also names the empty-dispatch cause",
);

const row = dispatchUsageRow(noChild);
const handback = neededFromLog([{
  key: "1:direct:0",
  state: "direct",
  startedAt: 0,
  outcome: { kind: "fell-through", reason: "the direct attempt kept no source change", dispatches: [row] },
}]);
assert(handback.includes("no child started"), "the lean hand-back names the empty dispatch cause");
const leanRun: LeanRun = {
  schema: 1,
  issue: 1,
  version: "test",
  models: {},
  baseSha: "0".repeat(40),
  branch: "feature/issue-1",
  state: "handed-back",
  counters: INITIAL_COUNTERS,
  steps: [{
    key: "1:direct:0",
    state: "direct",
    startedAt: 0,
    outcome: { kind: "fell-through", reason: "the direct attempt kept no source change", dispatches: [row] },
  }],
};
const projected = leanIssueResult(leanRun, 10);
assert(projected.failure?.cause === "no-child-started", "the lean host result carries the empty dispatch cause");

const partialRow = dispatchUsageRow({
  role: "developer",
  ok: false,
  text: "partial review",
  toolUses: [],
  ms: 1000,
  exitCode: 143,
  killCause: "timeout",
});
const partialProjected = leanIssueResult({
  ...leanRun,
  steps: [{
    key: "1:direct:0",
    state: "direct",
    startedAt: 0,
    outcome: {
      kind: "fell-through",
      reason: "no complete answer",
      dispatches: [partialRow],
    },
  }],
}, 30);
assert(partialProjected.failure !== undefined, "a partial-output failure is still projected");
assert(
  !partialProjected.failure.errorTail?.includes("printed nothing"),
  "a child with partial output is not described as having printed nothing",
);

const deckState = { ...emptyRunningState("developer"), done: true, ok: false, cause: dispatchCauseText(noChild) };
assert(formatRow({ label: "developer", state: deckState, startedAt: 0 }, 1).includes("no child started"), "the dispatch deck row names the cause");
const lifecycle = formatLine({ kind: "failed", jobId: "j", label: "developer", cause: dispatchCauseText(noChild) });
assert(lifecycle.includes("no child started"), "the dispatch lifecycle line names the cause");

console.log(`\nexit ${exit}`);
process.exit(exit);
