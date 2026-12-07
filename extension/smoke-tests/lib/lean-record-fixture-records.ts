/**
 * smoke-tests/lib/lean-record-fixture-records.ts — the lean records the crash
 * projection cases seed, built through the engine's own constructor.
 *
 * `createRun` is what `runLean` creates a fresh record with, and `loadRun`
 * (`lean/state-store.ts`) is the gate every reader of the file goes through: a
 * record assembled any other way is a guess about the shape, and a case would
 * then be asserting against a file no drive could have written — the failure mode
 * `lean-real-log-fixture.ts` documents for hand-written step logs. Everything
 * except `state`, `steps` and `result` is `createRun`'s own output here.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { LeanRun, LeanState } from "../../src/lean/state.ts";
import { createRun } from "../../src/lean/state.ts";

/** A full lowercase oid, so `assertRunFile` accepts the record's base. */
export const BASE_SHA = "0123456789abcdef0123456789abcdef01234567";

/** The one decided `ready` step every seeded record carries. */
function readyStep(issue: number): LeanRun["steps"][number] {
  return {
    key: `${issue}:ready:0`,
    state: "ready",
    startedAt: 1,
    endedAt: 2,
    outcome: { kind: "ok" },
  };
}

/** A lean record that reached a terminal state, stamped with that state's code. */
export function terminalLeanRecord(issue: number, state: LeanState, code: number): LeanRun {
  return {
    ...createRun({
      issue,
      version: "test",
      models: {},
      baseSha: BASE_SHA,
      branch: `feature/issue-${issue}`,
    }),
    state,
    steps: [readyStep(issue)],
    result: { code, reason: `seeded ${state}` },
  };
}

/**
 * The bytes a process killed mid-step leaves: the write-ahead with no outcome,
 * no terminal stamp, and the run still sitting in the state it was working on.
 *
 * Built from a real drive where possible (`driveUntilKilled` in
 * `lean-real-log-fixture.ts`); this is the seeded form for a case that needs the
 * shape without running the engine — the fold accepts it because the blank entry
 * is the newest one, which is exactly what a drive persists at that moment.
 */
export function nonTerminalLeanRecord(issue: number, state: LeanState): LeanRun {
  const steps: LeanRun["steps"] = [
    readyStep(issue),
    { key: `${issue}:direct:0`, state: "direct", startedAt: 3 },
  ];
  return {
    ...createRun({
      issue,
      version: "test",
      models: {},
      baseSha: BASE_SHA,
      branch: `feature/issue-${issue}`,
    }),
    state,
    counters: { buildAttempts: 1, reviewDone: false, draft: true },
    steps,
  };
}

/**
 * Write a lean record that reached a terminal state, as the engine's own `saveRun`
 * would have left it.
 *
 * `driveRun` cannot produce these on command — it drives to whatever the table says
 * and only `landed` is the HAPPY script's ending — and the terminal record a
 * never-printed run leaves behind is the bytes this case needs. It is built with
 * `createRun` and one decided step per visit, so `loadRun` accepts it rather than
 * the reader meeting a fixture's guess about the shape.
 */
export async function seedTerminalLeanRecord(
  repoRoot: string,
  issue: number,
  state: LeanState,
  code: number,
): Promise<void> {
  const base = createRun({
    issue,
    version: "test",
    models: {},
    baseSha: BASE_SHA,
    branch: `feature/issue-${issue}`,
  });
  const run = {
    ...base,
    state,
    counters: { ...base.counters, buildAttempts: 1 },
    steps: [
      {
        key: `${issue}:ready:0`,
        state: "ready" as const,
        startedAt: 1,
        endedAt: 2,
        outcome: { kind: "ok" as const },
      },
    ],
    result: { code, reason: `seeded ${state}` },
  };
  await mkdir(path.join(repoRoot, ".pi", "lean-state"), { recursive: true });
  await writeFile(
    path.join(repoRoot, ".pi", "lean-state", `${issue}.json`),
    JSON.stringify(run, null, 2),
    "utf8",
  );
}
