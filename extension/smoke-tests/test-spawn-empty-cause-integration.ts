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
import { continuationRow } from "../src/fixer-truncation.ts";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import { dispatchUsageRow } from "../src/lean/step-budget.ts";
import { INITIAL_COUNTERS, type LeanRun } from "../src/lean/state.ts";
import { emptyRunningState } from "../src/progress.ts";
import { spawnSpecialist } from "../src/spawn.ts";
import { formatLine } from "../src/lifecycle-scrollback.ts";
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
  return {
    role: "developer",
    ok: false,
    text: "",
    toolUses: [],
    ms: 1,
    exitCode: null,
    ...over,
  };
}

const noChild = noChildStartedResult("developer", new Error("spawn ENOENT"), 1);
const row = dispatchUsageRow(noChild);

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

let thrownProgressCause: string | undefined;
const thrownSpawn = await rejectionResult(
  withEnv(
    { PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1", PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" },
    () =>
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
assert(thrownSpawn.result?.cause === "no-child-started", "a fake spawn that throws before a pid is classified as no child started");
assert(thrownSpawn.result?.exitCode === null, "the fake spawn throw does not acquire an exit status");
assert(
  thrownProgressCause?.includes("no child started") === true,
  "a pre-spawn refusal reaches the live deck state",
);

const forbiddenSpawn = await rejectionResult(
  withEnv(
    { PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1", PI_ENSEMBLE_ALLOW_LIVE_SPAWN: undefined },
    () =>
      spawnSpecialist(
        { role: "developer", prompt: "offline" },
        { spawnFn: () => { throw new Error("must not be called"); } },
      ),
  ),
);
assert(
  forbiddenSpawn.rejected && forbiddenSpawn.result?.causeReason === "live-spawn-forbidden",
  "the live-spawn guard has its own named reason on the rejection",
);

const preflightCauses = await withEnv(
  { PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1", PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" },
  async () => {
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
  },
);
assert(
  preflightCauses[0]?.result?.causeReason === "guard-companion-missing",
  "the real spawn boundary names a missing guard companion",
);
assert(
  preflightCauses[1]?.result?.causeReason === "preflight-failure",
  "the real spawn boundary names a preflight failure",
);

const silentChild = await withEnv(
  { PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1", PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" },
  () =>
    spawnSpecialist(
      { role: "developer", prompt: "offline" },
      {
        spawnFn: (_command, _args, options) => spawn("true", [], options),
      },
    ),
);
assert(silentChild.started === true, "a real child records that it started");
assert(silentChild.cause === "ran-without-output", "a real child that exits silently reports that it ran");
assert(silentChild.exitCode === 0, "the silent child keeps its real zero status");

const abortController = new AbortController();
abortController.abort();
const abortedDispatch = await dispatchCore(
  { sendUserMessage: () => undefined },
  { role: "developer", prompt: "offline" },
  { signal: abortController.signal },
);
assert(abortedDispatch.cause === "no-child-started", "the already-aborted dispatch has a no-child cause");
assert(abortedDispatch.exitCode === null && abortedDispatch.killCause === "abort", "the abort arm publishes no invented 137");
assert(
  formatSingleReport("job", "developer", abortedDispatch).includes("no child started"),
  "the abort report names the no-child cause before its kill taxonomy",
);

const continuationExit = continuationRow(
  { ok: false, reason: "no-answer", exit: { exitCode: 2 } },
  "developer",
  undefined,
);
assert(
  continuationExit.cause === "child-exited-with-status" &&
    continuationExit.terminal.kind === "status" &&
    continuationExit.terminal.code === 2,
  "a continuation keeps its real non-zero exit in the lean row",
);
const continuationSignal = continuationRow(
  { ok: false, reason: "no-answer", exit: { signal: "SIGTERM" } },
  "developer",
  undefined,
);
assert(
  continuationSignal.cause === "child-killed-by-signal" &&
    continuationSignal.terminal.kind === "signal",
  "a continuation keeps its real signal in the lean row",
);
const continuationBound = continuationRow({ ok: false, reason: "timeout" }, "developer", undefined);
assert(
  continuationBound.cause === "killed-at-bound" && continuationBound.killCause === "child-bound",
  "a continuation bound keeps its kill attribution",
);
const continuationRefused = continuationRow(
  { ok: false, reason: "spawn-failed", causeReason: "guard-companion-missing" },
  "developer",
  undefined,
);
assert(
  continuationRefused.cause === "no-child-started" &&
    continuationRefused.started === false &&
    continuationRefused.causeReason === "guard-companion-missing",
  "a continuation spawn refusal preserves its named no-child reason",
);
const continuationSuccess = continuationRow(
  { ok: true, text: "reply", exit: { exitCode: 2 } },
  "developer",
  undefined,
);
assert(
  continuationSuccess.terminal.kind === "status" && continuationSuccess.terminal.code === 2,
  "a successful reply does not erase the child's real non-zero exit",
);
const continuationUnknownExit = continuationRow({ ok: true, text: "reply" }, "developer", undefined);
assert(
  continuationUnknownExit.terminal.kind === "none",
  "a successful reply without an exit record does not invent status zero",
);

const handback = neededFromLog([
  {
    key: "1:direct:0",
    state: "direct",
    startedAt: 0,
    outcome: {
      kind: "fell-through",
      reason: "the direct attempt kept no source change",
      dispatches: [row],
    },
  },
]);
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
  steps: [
    {
      key: "1:direct:0",
      state: "direct",
      startedAt: 0,
      outcome: {
        kind: "fell-through",
        reason: "the direct attempt kept no source change",
        dispatches: [row],
      },
    },
  ],
};
const projected = leanIssueResult(leanRun, 10);
assert(projected.failure?.cause === "no-child-started", "the lean host result carries the empty dispatch cause");

const deckState = { ...emptyRunningState("developer"), done: true, ok: false, cause: dispatchCauseText(noChild) };
assert(formatRow({ label: "developer", state: deckState, startedAt: 0 }, 1).includes("no child started"), "the dispatch deck row names the cause");
const lifecycle = formatLine({ kind: "failed", jobId: "j", label: "developer", cause: dispatchCauseText(noChild) });
assert(lifecycle.includes("no child started"), "the dispatch lifecycle line names the cause");

const syntheticOutput = result({ text: "aggregate reply", exitCode: null });
const syntheticOutputRow = dispatchUsageRow(syntheticOutput);
assert(syntheticOutputRow.cause === "output", "a synthetic result with output remains recordable");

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
assert(
  rejectedReports.some((message) => message.includes("no child started")),
  "a rejected pre-spawn job report names its no-child cause",
);

{
  const eaccesReports: string[] = [];
  await withEnv(
    { PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1", PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" },
    async () => {
      startJob(
        { sendUserMessage: (content: string) => eaccesReports.push(content) } as never,
        {
          label: "developer",
          role: "developer",
          work: () =>
            spawnSpecialist(
              { role: "developer", prompt: "offline" },
              {
                spawnFn: () => {
                  throw new Error("spawn EACCES");
                },
              },
            ),
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
    },
  );
  assert(
    eaccesReports.some((message) => message.includes("no child started")),
    "a pre-pid spawn EACCES refusal produces a no-child-started report",
  );
}

const batchReports: string[] = [];
startBatch(
  { sendUserMessage: (content: string) => batchReports.push(content) } as never,
  {
    batchLabel: "empty-batch",
    members: [
      {
        label: "developer",
        role: "developer",
        work: async () => {
          throw new Error("spawn ENOENT");
        },
      },
    ],
  },
);
await new Promise((resolve) => setTimeout(resolve, 50));
assert(
  batchReports.some((message) => message.includes("cause: no child started")),
  "a rejected batch member report names its own no-child cause",
);

{
  const handle = startJob(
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
  const refusal = await rejectionResult(handle.completion);
  assert(
    refusal.rejected && refusal.result?.cause === "no-child-started" && refusal.result.exitCode === null,
    "a driver-owned pre-spawn rejection keeps rejecting with its own cause",
  );
}

{
  const handle = startJob(
    { sendUserMessage: () => undefined } as never,
    {
      label: "driver-legacy-empty",
      role: "developer",
      ownerKind: "driver",
      work: async () => result(),
    },
  );
  const legacyEmpty = await handle.completion;
  assert(
    legacyEmpty.cause === "no-child-started" && legacyEmpty.exitCode === null,
    "a legacy empty result without a pid gets a closed cause at the caller boundary",
  );
}

{
  const handle = startJob(
    { sendUserMessage: () => undefined } as never,
    {
      label: "driver-runtime-error",
      role: "developer",
      ownerKind: "driver",
      work: async () => {
        throw new Error("transport-level crash");
      },
    },
  );
  let rejected = false;
  try {
    await handle.completion;
  } catch {
    rejected = true;
  }
  assert(rejected, "an unrelated runtime rejection keeps its existing rejection semantics");
}

console.log(`\nexit ${exit}`);
process.exit(exit);
