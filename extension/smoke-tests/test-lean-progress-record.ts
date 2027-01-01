#!/usr/bin/env bun
/** Read-time childless, dead-process and owner-liveness views of a lean record. */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createStepProgress, refreshRunRecord } from "../src/lean/progress-record.ts";
import { createRun, loadRun, type LeanRun, saveRun } from "../src/lean/state.ts";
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

function record(progress: LeanRun["steps"][number]["progress"], owner?: LeanRun["owner"]): LeanRun {
  return {
    ...createRun({ issue: 1, version: "test", models: {}, baseSha: BASE_SHA, branch: "lean/issue-1" }),
    state: "direct",
    ...(owner === undefined ? {} : { owner }),
    steps: [{ key: "1:direct:0", state: "direct", startedAt: 1_000, progress }],
  };
}

{
  const out = renderLeanStatus(
    record({
      child: {
        role: "developer",
        startedAt: 1_000,
        lastActivityAt: 2_000,
        attempt: 2,
        alive: true,
      },
    }),
    "/repo",
    5_000,
  );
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
        role: "developer",
        startedAt: 1_000,
        lastActivityAt: 2_000,
        attempt: 1,
        alive: true,
        pid: DEAD_PID,
        host: selfIdentity().host,
        pidns: selfIdentity().pidns,
        startTime: "1",
      },
    }),
  );
  const child = refreshed.steps[0]?.progress?.child;
  check(child?.alive === false, "a dead recorded child never reloads as live");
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
    record({
      child: {
        role: "developer",
        startedAt: 1_000,
        lastActivityAt: 2_000,
        attempt: 1,
        alive: false,
      },
    }),
  );
  check(
    refreshed.steps[0]?.progress?.noChildSince === 2_000,
    "an already-ended child still gets a childless timestamp",
  );
}

{
  const refreshed = refreshRunRecord(
    record({
      child: {
        role: "developer",
        startedAt: 1_000,
        lastActivityAt: 2_000,
        attempt: 1,
        alive: true,
        pid: DEAD_PID,
        host: "another-host",
        pidns: selfIdentity().pidns,
        startTime: "1",
      },
      noChildSince: 1_500,
    }),
  );
  const progress = refreshed.steps[0]?.progress;
  check(progress?.child?.alive === undefined, "a foreign child identity stays unknown, not dead");
  check(progress?.noChildSince === undefined, "an unknown child is not presented as a childless step");
  check(refreshRunRecord(refreshed) === refreshed, "an unknown liveness view is stable on a second read");
}

{
  const dir = mkdtempSync(path.join(tmpdir(), "lean-progress-record-"));
  try {
    const run = record(
      {
        child: {
          role: "developer",
          startedAt: 1_000,
          lastActivityAt: 2_000,
          attempt: 2,
          alive: true,
        },
      },
      { ...selfIdentity(), alive: true },
    );
    saveRun(dir, run);
    const loaded = loadRun(dir, 1);
    check(loaded?.owner?.pid === process.pid, "the owner survives the state-file round trip");
    check(loaded?.steps[0]?.progress?.child?.attempt === 2, "child progress survives the state-file round trip");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const saved: LeanRun[] = [];
  const initial = record({
    child: {
      role: "developer",
      startedAt: 1_000,
      lastActivityAt: 2_000,
      attempt: 1,
      alive: false,
    },
  });
  const progress = createStepProgress(initial, "1:direct:0", "direct", () => 3_000, (run) =>
    saved.push(run),
  );
  progress.registerProgressClose(() => {
    progress.noteProgress({ noChildSince: 3_000 });
  });
  await progress.close();
  check(
    saved.at(-1)?.steps[0]?.progress?.noChildSince === 3_000,
    "a progress closer can persist its final childless write during settlement",
  );
}

process.exit(exit);
