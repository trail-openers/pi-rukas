#!/usr/bin/env bun
/** Signal stops are resumable step boundaries, not terminal verdicts. */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adoptSupersedes, LeanAdoptRefusal } from "../src/lean/adopt.ts";
import { runLean, type LeanHandlers } from "../src/lean/engine.ts";
import { LeanRestartRefusal, restartSupersedes } from "../src/lean/restart.ts";
import { createRun, LeanStateError, leanStateFile, loadRun } from "../src/lean/state.ts";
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
    const child = new AbortController();
    let resolveDirect!: (outcome: { kind: "fell-through" }) => void;
    const directPromise = new Promise<{ kind: "fell-through" }>((resolve) => {
      resolveDirect = resolve;
    });
    let markStarted!: () => void;
    const directStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let directCalls = 0;
    const firstPromise = runLean({
      repoRoot: dir,
      issue: 2839,
      childSignal: child.signal,
      seed,
      handlers: {
        ready: async () => ({ kind: "ok" }),
        direct: () => {
          directCalls++;
          markStarted();
          return directPromise;
        },
        handback: async () => ({ kind: "done" }),
      },
    });
    await directStarted;
    // The engine's await reaction is registered before this one. Resolving the
    // handler therefore marks it finished before the signal reaches settle().
    void directPromise.then(() => child.abort("signal"));
    resolveDirect({ kind: "fell-through" });
    const first = await firstPromise;
    const stopped = loadRun(dir, 2839);
    assert(first.code === 21, "a completed step still stops with 21");
    assert(
      stopped?.steps.find((s) => s.state === "direct")?.outcome?.kind === "fell-through",
      "a handler that finished before the signal keeps its outcome",
    );
    assert(stopped?.result === undefined, "the completed step is not stamped as a terminal result");
    let resumedDirectCalls = 0;
    const second = await runLean({
      repoRoot: dir,
      issue: 2839,
      seed,
      handlers: {
        ready: async () => {
          throw new Error("ready must not replay");
        },
        direct: async () => {
          resumedDirectCalls++;
          return { kind: "fell-through" };
        },
        handback: async () => ({ kind: "done" }),
      },
    });
    assert(second.code === 10, "the rerun derives the next state from the saved outcome");
    assert(directCalls === 1 && resumedDirectCalls === 0, "the completed step is not run again");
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

{
  const stopped = {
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
  let restartRefused = false;
  try {
    restartSupersedes(stopped, true);
  } catch (err) {
    restartRefused = err instanceof LeanRestartRefusal;
  }
  assert(restartRefused, "--restart refuses an unfinished signal stop");
  let adoptRefused = false;
  try {
    adoptSupersedes({ ...stopped, adopt: "a".repeat(40) }, "b".repeat(40));
  } catch (err) {
    adoptRefused = err instanceof LeanAdoptRefusal;
  }
  assert(adoptRefused, "--adopt refuses a different head for an unfinished signal stop");
}

{
  const { dir, cleanup } = tempDir();
  try {
    const file = leanStateFile(dir, 2839);
    mkdirSync(path.dirname(file), { recursive: true });
    const stopped = {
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
    writeFileSync(file, JSON.stringify(stopped), "utf8");
    let refused = false;
    try {
      await runLean({
        repoRoot: dir,
        issue: 2839,
        handlers: {},
        seed,
        isStale: async () => true,
      });
    } catch (err) {
      refused = err instanceof LeanStateError;
    }
    assert(refused, "a stale callback cannot discard a signal-stopped record");
    assert(loadRun(dir, 2839)?.stopCode === 21, "the signal-stopped record survives the refusal");
  } finally {
    cleanup();
  }
}

process.exit(failures());
