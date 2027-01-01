#!/usr/bin/env bun
/** Signal stops are resumable step boundaries, not terminal verdicts. */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runLean, type LeanHandlers } from "../src/lean/engine.ts";
import { createRun, leanStateFile, loadRun } from "../src/lean/state.ts";
import { FIXTURE_BASE_SHA, makeAssert, tempDir } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const seed = {
  version: "test",
  baseSha: FIXTURE_BASE_SHA,
  branch: "feature/issue-2839",
};

{
  const { dir, cleanup } = tempDir();
  try {
    const child = new AbortController();
    let directCalls = 0;
    let releaseDirect!: () => void;
    let markDirectStarted!: () => void;
    const directGate = new Promise<void>((resolve) => {
      releaseDirect = resolve;
    });
    const directStarted = new Promise<void>((resolve) => {
      markDirectStarted = resolve;
    });
    const firstHandlers: LeanHandlers = {
      ready: async () => ({ kind: "ok" }),
      direct: async () => {
        directCalls++;
        markDirectStarted();
        await directGate;
        return { kind: "fell-through" };
      },
      handback: async () => ({ kind: "done" }),
    };
    let firstSettled = false;
    const firstPromise = runLean({
      repoRoot: dir,
      issue: 2839,
      handlers: firstHandlers,
      childSignal: child.signal,
      seed,
    });
    void firstPromise.then(
      () => {
        firstSettled = true;
      },
      () => {
        firstSettled = true;
      },
    );
    await directStarted;
    child.abort("signal");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert(!firstSettled, "the signal does not cut a running step mid-step");
    releaseDirect();
    const first = await firstPromise;
    const stopped = loadRun(dir, 2839);
    assert(first.code === 21, `a signal stop publishes 21 (got ${first.code})`);
    assert(first.state === "handed-back", "the signal stop has a projectable state");
    assert(stopped?.result === undefined, "a signal stop stamps no terminal result");
    assert(stopped?.stopCode === 21, "the signal stop records stopCode 21");
    assert(
      stopped?.steps.find((s) => s.state === "direct")?.outcome === undefined,
      "the interrupted step remains undecided",
    );

    let resumedDirectCalls = 0;
    const second = await runLean({
      repoRoot: dir,
      issue: 2839,
      handlers: {
        ready: async () => {
          throw new Error("the completed ready step must not run again");
        },
        direct: async () => {
          resumedDirectCalls++;
          return { kind: "fell-through" };
        },
        handback: async () => ({ kind: "done" }),
      },
      seed,
    });
    assert(second.code === 10, `the rerun derives its own code (got ${second.code})`);
    assert(second.code !== 21, "the rerun does not return the prior signal code");
    assert(directCalls === 1 && resumedDirectCalls === 1, "only the undecided step runs again");
  } finally {
    cleanup();
  }
}

{
  const { dir, cleanup } = tempDir();
  try {
    const file = leanStateFile(dir, 2839);
    mkdirSync(path.dirname(file), { recursive: true });
    const valid = {
      ...createRun({
        issue: 2839,
        version: "test",
        models: {},
        baseSha: FIXTURE_BASE_SHA,
        branch: "feature/issue-2839",
      }),
      state: "handed-back" as const,
      stopCode: 21,
    };
    writeFileSync(file, JSON.stringify(valid), "utf8");
    assert(loadRun(dir, 2839)?.stopCode === 21, "the loader accepts a validated signal stop");
    for (const [label, record] of [
      ["a non-integer", { ...valid, stopCode: "21" }],
      ["an abort code that lean does not publish", { ...valid, stopCode: 20 }],
      ["a crash code that is not a signal stop", { ...valid, stopCode: 30 }],
      ["an unknown stop code", { ...valid, stopCode: 999 }],
      ["a nonterminal signal snapshot", { ...valid, state: "direct" }],
      ["a terminal result beside the stop", { ...valid, result: { code: 10, reason: "bad" } }],
    ] as const) {
      writeFileSync(file, JSON.stringify(record), "utf8");
      let thrown: unknown;
      try {
        loadRun(dir, 2839);
      } catch (err) {
        thrown = err;
      }
      assert(thrown instanceof Error, `the loader rejects ${label}`);
    }
  } finally {
    cleanup();
  }
}

process.exit(failures());
