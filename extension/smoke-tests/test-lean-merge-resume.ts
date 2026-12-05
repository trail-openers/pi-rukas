#!/usr/bin/env bun
/**
 * `--merge never` at a resume (#2676): on the record and said before any step runs, and a write that fails
 * stops the run. The engine is driven directly over a one-step record; the landings themselves are rows of
 * `test-lean-merge-permission-resume.ts`.
 */
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type LeanRun, createRun, leanStateFile, loadRun, saveRun, stepKey } from "../src/lean/state.ts";
import { runLean } from "../src/lean/engine.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
type Caller = "allowed" | "never";

async function resume(created: Caller | undefined, seed: Caller | undefined, frozen = false, at: Partial<LeanRun> = {}) {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "lean-merge-resume-"));
  const file = leanStateFile(repoRoot, 7);
  saveRun(repoRoot, {
    ...createRun({ issue: 7, version: "t", models: {}, baseSha: "", branch: "", callerMerge: created }),
    ...at,
  });
  const stderr: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((s: string | Uint8Array) => stderr.push(String(s)) > 0) as typeof write;
  let atStep: { stored?: string; saidBefore: boolean } | undefined;
  let threw = "";
  try {
    await runLean({
      repoRoot,
      issue: 7,
      seed: { callerMerge: seed },
      handlers: {
        ready: async () => {
          atStep = { stored: loadRun(repoRoot, 7)?.callerMerge, saidBefore: /--merge never/.test(stderr.join("")) };
          return { kind: "infra", reason: "enough" };
        },
        handback: async () => ({ kind: "done" }),
      },
      // The directory stops taking writes once the lock is held: the next write is the one under test.
      isStale: async () => {
        if (frozen) chmodSync(path.dirname(file), 0o555);
        return false;
      },
    });
  } catch (err) {
    threw = String(err);
  } finally {
    process.stderr.write = write;
    chmodSync(path.dirname(file), 0o755);
  }
  const stored = loadRun(repoRoot, 7);
  rmSync(repoRoot, { recursive: true, force: true });
  return { atStep, threw, stored, said: stderr.join("") };
}

for (const created of ["allowed", undefined] as (Caller | undefined)[]) {
  const { atStep, said } = await resume(created, "never");
  assert(
    atStep?.stored === "never" && atStep.saidBefore && said.includes(`was ${created ?? "not stated"}`),
    `created ${String(created)}, resumed never: stored and said before the first step (${JSON.stringify(atStep)} ${said})`,
  );
}
for (const [created, seed] of [
  ["never", "allowed"],
  ["never", "never"],
  ["allowed", "allowed"],
  ["allowed", undefined],
  [undefined, "allowed"],
] as [Caller | undefined, Caller | undefined][]) {
  const { atStep, stored } = await resume(created, seed);
  assert(
    atStep !== undefined && !atStep.saidBefore && atStep.stored === created && stored?.callerMerge === created,
    `created ${String(created)}, resumed ${String(seed)}: the record keeps its value (${JSON.stringify(atStep)})`,
  );
}
{
  const { atStep, threw, stored, said } = await resume("allowed", "never", true, {
    // A step already written ahead: re-running it needs no write of its own, so only this one can stop it.
    steps: [{ key: stepKey(7, "ready", 0), state: "ready", startedAt: 1 }],
  });
  assert(
    threw !== "" && atStep === undefined && stored?.callerMerge === "allowed" && !/--merge never/.test(said),
    `a write that fails stops the run before any step (${threw})`,
  );
}
{
  // A finished run is replayed as it stands: its record says what it was run with, and no step runs.
  const { atStep, stored, threw } = await resume("allowed", "never", false, {
    state: "handed-back",
    steps: [
      { key: stepKey(7, "ready", 0), state: "ready", startedAt: 1, endedAt: 2, outcome: { kind: "infra", reason: "x" } },
      { key: stepKey(7, "handback", 0), state: "handback", startedAt: 3, endedAt: 4, outcome: { kind: "done" } },
    ],
    result: { code: 10, reason: "x" },
  });
  assert(
    atStep === undefined && threw === "" && stored?.callerMerge === "allowed",
    `a finished run: nothing runs and its record is left (${threw} ${String(stored?.callerMerge)})`,
  );
}

process.exit(failures());
