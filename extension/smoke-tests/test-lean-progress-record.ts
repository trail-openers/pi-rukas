#!/usr/bin/env bun
/** Read-time childless, dead-process and owner-liveness views of a lean record. */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createStepProgress, refreshRunRecord } from "../src/lean/progress-record.ts";
import { createRun, loadRun, type LeanRun, saveRun } from "../src/lean/state.ts";
import { progressProblem } from "../src/lean/state-outcome.ts";
import { selfIdentity } from "../src/process-liveness.ts";
import { renderLeanStatus } from "../src/work-status.ts";
import { withEnv } from "./lib/env-scope.ts";

let exit = 0;
function check(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const BASE_SHA = "0123456789abcdef0123456789abcdef01234567";
const DEAD_PID = 4294967200;
const child = {
  role: "developer",
  startedAt: 1_000,
  lastActivityAt: 2_000,
  attempt: 2,
  alive: true,
};

function record(
  progress: LeanRun["steps"][number]["progress"],
  owner?: LeanRun["owner"],
): LeanRun {
  return {
    ...createRun({ issue: 1, version: "test", models: {}, baseSha: BASE_SHA, branch: "lean/issue-1" }),
    state: "direct",
    ...(owner === undefined ? {} : { owner }),
    steps: [{ key: "1:direct:0", state: "direct", startedAt: 1_000, progress }],
  };
}

{
  const out = renderLeanStatus(record({ child }), "/repo", 5_000);
  check(out.includes("child: developer"), "status names the current child role");
  check(out.includes("attempt 2"), "status names the dispatch attempt");
  check(out.includes("age 4.0s"), "status renders the child age from the supplied clock");
  check(out.includes("last progress 3.0s ago"), "status renders the last turn boundary");
  check(out.includes("live"), "a progressing child is distinguishable as live");
}

{
  const out = renderLeanStatus(record({ noChildSince: 1_000 }), "/repo", 5_000);
  check(out.includes("no live child for 4.0s"), "a childless step reports how long it has had none");
}

{
  const out = renderLeanStatus(
    record({
      child: { ...child, attempt: 2, alive: false },
      liveChild: { ...child, attempt: 1 },
    }),
    "/repo",
    5_000,
  );
  check(out.includes("live child: developer"), "a live older dispatch remains visible");
  check(!out.includes("no live child for"), "a live older dispatch is not called childless");
}

{
  await withEnv({ PI_ENSEMBLE_QUIET_STATUS: "1" }, async () => {
    const out = renderLeanStatus(
      record({ noChildSince: 1_000 }, { ...selfIdentity(), alive: true }),
      "/repo",
      5_000,
    );
    check(out.includes("owner:"), "quiet status still names the run owner");
    check(out.includes("alive"), "quiet status still reports owner liveness");
    check(out.includes("no live child for 4.0s"), "quiet status keeps the childless duration");
  });
}

{
  const refreshed = refreshRunRecord(
    record({
      child: {
        ...child,
        attempt: 1,
        pid: DEAD_PID,
        host: selfIdentity().host,
        pidns: selfIdentity().pidns,
        startTime: "1",
      },
    }),
  );
  check(refreshed.steps[0]?.progress?.child?.alive === false, "a dead recorded child never reloads as live");
  check(refreshed.steps[0]?.progress?.noChildSince === 2_000, "a dead child gets a childless timestamp");
}

{
  const refreshed = refreshRunRecord(
    record(
      { noChildSince: 1_000 },
      { ...selfIdentity(), pid: DEAD_PID, startTime: "1", alive: true },
    ),
  );
  check(refreshed.owner?.alive === false, "a dead run owner reloads as not alive");
}

{
  const refreshed = refreshRunRecord(
    record({ child }, { ...selfIdentity(), pid: DEAD_PID, startTime: "1", alive: true }),
  );
  check(
    refreshed.steps[0]?.progress?.child?.alive === false,
    "an open child does not stay live after its run owner dies",
  );
}

{
  check(progressProblem({ child }, "direct") === undefined, "the direct step owns child progress");
  check(progressProblem({ child }, "review") !== undefined, "another step cannot own child progress");
  check(
    progressProblem({ child: { ...child, attempt: 0 } }, "direct") !== undefined,
    "an invalid attempt is refused",
  );
}

{
  const run = record({});
  run.steps = [
    {
      key: "1:direct:0",
      state: "direct",
      startedAt: 1_000,
      endedAt: 3_000,
      outcome: {
        kind: "delivered",
        child: { ...child, alive: false },
        liveChild: { ...child, attempt: 1, alive: false },
        noChildSince: 1_000,
      },
    },
  ];
  const refreshed = refreshRunRecord(run);
  const outcome = refreshed.steps[0]?.outcome;
  check(outcome?.liveChild === undefined, "a refreshed outcome drops its ended older-child row");
  check(outcome?.noChildSince === 1_000, "the refreshed outcome keeps its childless timestamp");
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-progress-record-"));
  try {
    const run = record(
      { child: { ...child, attempt: 2, alive: false }, liveChild: { ...child, attempt: 1 } },
      { ...selfIdentity(), alive: true },
    );
    saveRun(dir, run);
    const loaded = loadRun(dir, 1);
    check(loaded?.owner?.pid === process.pid, "the owner survives the state-file round trip");
    check(loaded?.steps[0]?.progress?.child?.attempt === 2, "child progress survives the state-file round trip");
    check(loaded?.steps[0]?.progress?.liveChild?.attempt === 1, "the older live child survives the round trip");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const refreshed = refreshRunRecord({
    ...record({ child }),
    state: "handed-back",
    result: { code: 10, reason: "cut" },
  });
  check(
    refreshed.steps[0]?.progress?.child?.alive === false,
    "a terminal open step cannot reload with a live child",
  );
  check(
    typeof refreshed.steps[0]?.progress?.noChildSince === "number",
    "a terminal open step gets a childless timestamp",
  );
}

{
  const refreshed = refreshRunRecord({
    ...record({ noChildSince: 1_000 }, { ...selfIdentity(), alive: true }),
    state: "handed-back",
    result: { code: 10, reason: "done" },
  });
  check(refreshed.owner === undefined, "a terminal read does not retain a released owner");
}

{
  const identity = selfIdentity();
  const initial = record({
    child: {
      ...child,
      pid: process.pid,
      host: identity.host,
      pidns: identity.pidns,
      startTime: identity.startTime,
    },
  });
  const progress = createStepProgress(initial, "1:direct:0", "direct", () => 3_000, () => undefined);
  await progress.close();
  check(
    progress.current.steps[0]?.progress?.child?.alive === false,
    "final settlement does not preserve an older live child",
  );
}

{
  const identity = selfIdentity();
  const refreshed = refreshRunRecord(
    record({
      liveChild: {
        ...child,
        pid: DEAD_PID,
        host: identity.host,
        pidns: identity.pidns,
        startTime: "1",
      },
    }),
  );
  check(refreshed.steps[0]?.progress?.liveChild === undefined, "a dead lone liveChild row is removed");
  check(
    refreshed.steps[0]?.progress?.noChildSince === child.lastActivityAt,
    "a dead lone liveChild row gets a childless timestamp",
  );
}

process.exit(exit);
