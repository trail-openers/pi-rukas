#!/usr/bin/env bun
import type { spawn as NodeSpawn } from "node:child_process";
import {
  describeOutcome,
  formatBatchReport,
  formatDriverReport,
  formatSingleReport,
} from "../src/async-jobs-report.ts";
import { startJob } from "../src/async-jobs.ts";
import { formatRow } from "../src/dispatch-deck-rows.ts";
/** Offline matrix for dispatches that produce no output. */
import {
  DISPATCH_EMPTY_CAUSE,
  DISPATCH_NO_CHILD_REASONS,
  classifyDispatchEmptyCause,
  dispatchCauseDetail,
  dispatchCauseText,
  dispatchResultFromError,
  finalizeDispatchResult,
  formatDispatchCause,
  makeNoChildResult,
  terminalFromExit,
  withDispatchSpawnCause,
} from "../src/dispatch-empty-cause.ts";
import { withProviderBackoff } from "../src/dispatch-retry.ts";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import { dispatchesProblem } from "../src/lean/state-dispatches.ts";
import type { LeanRun } from "../src/lean/state.ts";
import { dispatchUsageRow } from "../src/lean/step-budget.ts";
import { formatLine } from "../src/lifecycle-scrollback.ts";
import { emptyRunningState } from "../src/progress.ts";
import { collapseEvents } from "../src/spawn-collapse-events.ts";
import { spawnSpecialist } from "../src/spawn.ts";
import type { DispatchResult } from "../src/types.ts";
import { withEnv } from "./lib/env-scope.ts";

let failures = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    failures++;
    console.error(`✗ ${message}`);
  }
}

function result(overrides: Partial<DispatchResult> = {}): DispatchResult {
  return {
    role: "ops",
    ok: false,
    text: "",
    toolUses: [],
    ms: 1,
    exitCode: null,
    ...overrides,
  };
}

const noChild = makeNoChildResult("ops", "live-spawn-forbidden", "offline gate");
assert(noChild.started === false, "a pre-spawn refusal records started=false");
assert(noChild.exitCode === null, "a pre-spawn refusal publishes no exit status");
assert(
  noChild.cause === DISPATCH_EMPTY_CAUSE.LIVE_SPAWN_FORBIDDEN,
  "the refusal has its own cause",
);
assert(
  formatDispatchCause(noChild.cause).includes("live spawn forbidden"),
  "the reason is operator-readable",
);

const guard = makeNoChildResult("ops", "guard-companion-missing", "missing companion");
const refused = makeNoChildResult("ops", "spawn-refused", "ENOENT");
const preflight = makeNoChildResult("ops", "preflight-failed", "bad preflight");
assert(
  new Set([guard.cause, refused.cause, preflight.cause]).size === 3,
  "no-child reasons do not collapse",
);
const reasonRows = DISPATCH_NO_CHILD_REASONS.map((reason) =>
  makeNoChildResult("ops", reason, `detail for ${reason}`, 1),
);
assert(
  new Set(reasonRows.map((row) => row.cause)).size === DISPATCH_NO_CHILD_REASONS.length,
  "every named no-child reason has a distinct closed-set value",
);
for (const row of reasonRows) {
  assert(
    row.cause !== undefined &&
      row.causeReason !== undefined &&
      formatDispatchCause(row.cause, row.causeDetail).includes("no child started"),
    `the ${row.causeReason ?? "unknown"} reason is reported`,
  );
}

const exited = finalizeDispatchResult(
  result({ started: true, terminal: terminalFromExit(1, null) }),
);
const signalled = finalizeDispatchResult(
  result({ started: true, terminal: terminalFromExit(null, "SIGTERM") }),
);
const killed = finalizeDispatchResult(
  result({ started: true, terminal: terminalFromExit(null, "SIGKILL"), killCause: "child-bound" }),
);
const ran = finalizeDispatchResult(
  result({ ok: true, started: true, terminal: terminalFromExit(0, null), text: "(no output)" }),
);
assert(exited.cause === DISPATCH_EMPTY_CAUSE.CHILD_EXITED, "a non-zero child exit is distinct");
assert(signalled.cause === DISPATCH_EMPTY_CAUSE.CHILD_SIGNALLED, "an outside signal is distinct");
assert(killed.cause === DISPATCH_EMPTY_CAUSE.CHILD_KILLED, "a bound kill is distinct");
assert(
  ran.cause === DISPATCH_EMPTY_CAUSE.RAN_WITHOUT_OUTPUT,
  "a silent completed child is distinct",
);
assert(
  new Set([exited.cause, signalled.cause, killed.cause, ran.cause]).size === 4,
  "all real-child causes are distinct",
);

const invented = finalizeDispatchResult(result({ exitCode: -2, ms: 1 }));
assert(invented.started === false, "a fast result without a pid is classified as no child started");
assert(invented.exitCode === null, "an invented negative status is not published");
assert(
  invented.cause?.startsWith("no-child-started:") === true,
  "the invented status maps to a named no-child cause",
);
assert(
  !formatSingleReport("job", "ops", invented).includes("exit -2"),
  "the report never renders -2 as an exit",
);
const driverReport = formatDriverReport("job", "ops", "fallback", "", invented);
assert(
  driverReport.includes("no child started") && !driverReport.includes("exit -2"),
  "the driver report names the no-child cause instead of an invented status",
);
const silentSuccess = finalizeDispatchResult(
  result({ ok: true, started: true, terminal: terminalFromExit(0, null), text: "(no output)" }),
);
const successfulDriverReport = formatDriverReport("job", "ops", "fallback", "", silentSuccess);
assert(
  !successfulDriverReport.includes("failed"),
  "a successful silent driver is not labelled failed",
);
const batchReport = formatBatchReport({
  batchId: "batch",
  batchLabel: "fallback",
  startedAt: 0,
  members: [{ jobId: "job", label: "ops", result: invented }],
});
assert(
  batchReport.includes("no child started") && !batchReport.includes("exit -2"),
  "the batch report names the no-child cause instead of an invented status",
);
assert(
  describeOutcome(invented).status.includes("no child started"),
  "the single report headline names the cause",
);
for (const exitCode of [0, 1, 137]) {
  const fast = finalizeDispatchResult(result({ exitCode, ms: 1 }));
  assert(
    fast.started === false &&
      fast.exitCode === null &&
      fast.cause?.startsWith("no-child-started:") === true,
    `a fast result with status ${exitCode} and no pid is not treated as a child exit`,
  );
}
const aborted = finalizeDispatchResult(result({ killCause: "abort", exitCode: 137, ms: 0 }));
assert(
  aborted.cause === DISPATCH_EMPTY_CAUSE.ABORTED_BEFORE_START && aborted.exitCode === null,
  "the historical aborted reply keeps its kill cause but publishes no invented status",
);

const fastKilled = finalizeDispatchResult(result({ killCause: "child-bound", ms: 1 }));
assert(
  fastKilled.started === false && fastKilled.cause?.startsWith("no-child-started:") === true,
  "a fast empty kill record without a pid is still no child started",
);
for (const ms of [50, 100]) {
  const nullSignal = result({ ms });
  nullSignal.signalCode = null as unknown as NodeJS.Signals;
  const classified = finalizeDispatchResult(nullSignal);
  assert(
    classified.started === false && classified.cause?.startsWith("no-child-started:") === true,
    `a null signal is not process evidence at ${ms}ms`,
  );
}

const reattached = finalizeDispatchResult(
  result({
    cause: DISPATCH_EMPTY_CAUSE.REATTACHED_WITHOUT_REPLAY,
    started: true,
    terminal: terminalFromExit(0, null),
    exitCode: 0,
  }),
);
assert(
  reattached.cause === DISPATCH_EMPTY_CAUSE.REATTACHED_WITHOUT_REPLAY,
  "re-attach without replay has its own cause",
);
assert(reattached.exitCode === null, "re-attach does not invent a zero exit");

const row = dispatchUsageRow(exited);
assert(row.cause === DISPATCH_EMPTY_CAUSE.CHILD_EXITED, "the lean row carries the cause");
assert(
  dispatchesProblem([{ ...row, cause: undefined }]) !== undefined,
  "a failed lean row cannot silently lose its cause",
);
assert(dispatchesProblem([row]) === undefined, "a validated cause row loads");
assert(
  dispatchesProblem([{ ...row, cause: "not-a-cause" }]) !== undefined,
  "an unknown cause is refused",
);
assert(
  dispatchesProblem([{ ...row, causeDetail: "bad\nline" }]) !== undefined,
  "a multiline cause detail is refused",
);

const handback = neededFromLog([
  {
    key: "7:direct:0",
    state: "direct",
    startedAt: 1,
    endedAt: 2,
    outcome: { kind: "error", message: "child failed", dispatches: [row] },
  },
]);
assert(handback.includes("child exited"), "the handback names the empty dispatch cause");

const lifecycle = formatLine({
  kind: "failed",
  jobId: "job",
  label: "ops",
  elapsedMs: 1,
  cause: exited.cause,
});
assert(lifecycle.includes("child exited"), "the dispatch lifecycle line names the cause");
assert(
  formatDispatchCause(
    exited.cause ?? DISPATCH_EMPTY_CAUSE.CHILD_EXITED,
    dispatchCauseDetail(exited),
  ).includes("exit 1"),
  "the child-exited cause retains the real exit status",
);
const lifecycleWithExit = formatLine({
  kind: "failed",
  jobId: "job",
  label: "ops",
  elapsedMs: 1,
  exitCode: 1,
  cause: exited.cause,
});
assert(lifecycleWithExit.includes("exit 1"), "the lifecycle retains a real exit status");

const deck = formatRow(
  {
    label: "ops",
    startedAt: 0,
    state: { ...emptyRunningState("ops"), done: true, cause: exited.cause },
  },
  1,
);
assert(deck.includes("child exited"), "the dispatch deck row names the cause");

const leanRun: LeanRun = {
  schema: 1,
  issue: 7,
  version: "test",
  models: {},
  baseSha: "a".repeat(40),
  branch: "lean/issue-7",
  state: "handed-back",
  counters: { buildAttempts: 1, reviewDone: false, draft: false },
  steps: [
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 1,
      endedAt: 2,
      outcome: { kind: "error", message: "child failed", dispatches: [row] },
    },
  ],
};
const projected = leanIssueResult(leanRun, 10);
assert(
  projected.failure?.dispatchCause === exited.cause,
  "the lean headless failure carries the cause",
);
assert(projected.failure?.cause === undefined, "the lean headless retry taxonomy is unchanged");
assert(
  projected.failure?.message.includes("child exited") === true,
  "the lean headless message names the cause",
);

await withEnv(
  { PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1", PI_ENSEMBLE_ALLOW_LIVE_SPAWN: undefined },
  async () => {
    let spawned = false;
    const forbidden = await spawnSpecialist(
      { role: "ops", prompt: "offline" },
      {
        spawnFn: () => {
          spawned = true;
          throw new Error("the offline gate must stop this spawn");
        },
      },
    );
    assert(
      forbidden.cause === DISPATCH_EMPTY_CAUSE.LIVE_SPAWN_FORBIDDEN,
      "the live-spawn guard has its own cause",
    );
    assert(!spawned, "the live-spawn-forbidden arm never reaches the process");
    let production: DispatchResult | undefined;
    let productionError: unknown;
    try {
      production = await spawnSpecialist({ role: "ops", prompt: "offline" });
    } catch (error) {
      productionError = error;
    }
    assert(
      productionError === undefined &&
        production?.cause === DISPATCH_EMPTY_CAUSE.LIVE_SPAWN_FORBIDDEN,
      "the production no-injection path returns the live-spawn cause",
    );
  },
);

await withEnv(
  { PI_ENSEMBLE_FORBID_LIVE_SPAWN: "0", PI_ENSEMBLE_ALLOW_LIVE_SPAWN: undefined },
  async () => {
    const thrown = await spawnSpecialist(
      { role: "ops", prompt: "offline" },
      {
        spawnFn: () => {
          throw new Error("ENOENT before process exists");
        },
      },
    );
    assert(thrown.started === false, "a fake spawn throw is classified as no child started");
    assert(thrown.exitCode === null, "a fake spawn throw has no invented exit status");
    assert(thrown.cause === DISPATCH_EMPTY_CAUSE.SPAWN_REFUSED, "the fake spawn refusal is named");
    let errorHandler: ((error: Error) => void) | undefined;
    const fakeChild = {
      pid: undefined,
      on(event: string, handler: (error: Error) => void) {
        if (event === "error") errorHandler = handler;
        return this;
      },
    };
    const missingPid = await spawnSpecialist(
      { role: "ops", prompt: "offline" },
      { spawnFn: (() => fakeChild) as unknown as typeof NodeSpawn },
    );
    errorHandler?.(new Error("ENOENT"));
    assert(
      errorHandler !== undefined &&
        missingPid.started === false &&
        missingPid.cause === DISPATCH_EMPTY_CAUSE.SPAWN_REFUSED,
      "a missing pid is handled as a refused spawn with an error listener",
    );
  },
);

const silent = collapseEvents(null, null, "ops", 1, 0, "");
assert(silent.started === true, "the real-child collapse records that a process existed");
assert(
  silent.cause === DISPATCH_EMPTY_CAUSE.RAN_WITHOUT_OUTPUT,
  `a silent child reports ran-without-output (${JSON.stringify(silent)})`,
);

let postStartError: unknown;
try {
  await withDispatchSpawnCause("ops", async (onChildStarted) => {
    onChildStarted();
    throw new Error("stdio attach failed after the pid existed");
  });
} catch (error) {
  postStartError = error;
}
const postStart = dispatchResultFromError("ops", postStartError, 1);
assert(postStart.started === true, "a post-pid failure is not misclassified as a refusal");
assert(
  postStart.cause === DISPATCH_EMPTY_CAUSE.RAN_WITHOUT_OUTPUT,
  "a post-pid empty failure keeps a real-child cause",
);

const first = makeNoChildResult("ops", "live-spawn-forbidden", "first", 1);
first.errorStop = { reason: "error", message: "429 status code, requested 1s retry delay" };
const fallback = makeNoChildResult("ops", "spawn-refused", "fallback", 1);
let retriedAttempts = 0;
const retried = await withProviderBackoff(
  async () => (retriedAttempts++ === 0 ? first : fallback),
  { maxAttempts: 2, sleep: async () => {} },
);
assert(retried.cause === DISPATCH_EMPTY_CAUSE.SPAWN_REFUSED, "the fallback keeps its own cause");
assert(
  retried.previousCause === DISPATCH_EMPTY_CAUSE.LIVE_SPAWN_FORBIDDEN,
  "the fallback retains the first cause",
);
assert(
  dispatchCauseText(retried)?.includes(
    "first dispatch: no child started (live spawn forbidden)",
  ) === true,
  "the fallback report names both its own cause and the first cause",
);

{
  const reports: string[] = [];
  const pi = {
    sendUserMessage(text: string) {
      reports.push(text);
    },
  } as unknown as Parameters<typeof startJob>[0];
  const { completion } = startJob(pi, {
    label: "plan",
    role: "ops",
    reportKind: "driver",
    work: async () => {
      throw new Error("git state failed");
    },
  });
  await completion.catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert(reports.length === 1, "a rejected driver produces one report");
  assert(
    !reports[0]?.includes("no child started"),
    "a generic driver pipeline error is not labelled as a spawn refusal",
  );
}

console.log(`\nexit ${failures}`);
process.exit(failures === 0 ? 0 : 1);
