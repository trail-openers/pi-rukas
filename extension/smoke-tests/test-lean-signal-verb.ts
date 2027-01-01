#!/usr/bin/env bun
/** The headless lean entry arms signals; the engine makes them resumable. */
import { projectIssueFromRecords } from "../src/headless/lean-crash-projection.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import {
  installSlashRunForTests,
  registerWorkLeanCommand,
} from "../src/lean/command-work-registration.ts";
import {
  armLeanSignals,
  LEAN_SIGNALS,
  type LeanSignalTarget,
} from "../src/headless/lean-signals.ts";
import { runWorkLean } from "../src/lean/command.ts";
import { runLean, type LeanHandlers } from "../src/lean/engine.ts";
import { EXIT_CODES } from "../src/lean/machine.ts";
import { loadRun } from "../src/lean/state.ts";
import { FIXTURE_BASE_SHA, makeAssert, tempDir } from "./lib/lean-engine-fixtures.ts";
import { fakeRun } from "./lib/work-lean-verb-fixture.ts";

const { assert, failures } = makeAssert();
type Handler = () => void;

function fakeSignals() {
  const handlers = new Map<string, Set<Handler>>();
  return {
    on(signal: NodeJS.Signals, fn: Handler) {
      if (!handlers.has(signal)) handlers.set(signal, new Set());
      handlers.get(signal)?.add(fn);
    },
    off(signal: NodeJS.Signals, fn: Handler) {
      handlers.get(signal)?.delete(fn);
    },
    fire(signal: NodeJS.Signals) {
      for (const fn of [...(handlers.get(signal) ?? [])]) fn();
    },
    get size() {
      return [...handlers.values()].reduce((n, set) => n + set.size, 0);
    },
  };
}

const seed = {
  version: "test",
  baseSha: FIXTURE_BASE_SHA,
  branch: "feature/issue-2839",
};
const host = { sendUserMessage: () => undefined, emit: () => undefined };

function issue(doc: Record<string, unknown> | undefined): Record<string, unknown> {
  return ((doc?.issues as Record<string, unknown>[] | undefined) ?? [])[0] ?? {};
}

for (const signal of LEAN_SIGNALS) {
  const { dir, cleanup } = tempDir();
  try {
    const signals = fakeSignals();
    let childAborted = false;
    const run: Parameters<typeof runWorkLeanVerb>[2] = async (repoRoot, issueNumber, opts) => {
      const result = await runLean({
        repoRoot,
        issue: issueNumber,
        childSignal: opts?.childSignal,
        seed,
        handlers: {
          ready: async () => ({ kind: "ok" }),
          direct: async (ctx) => {
            ctx.childSignal?.addEventListener(
              "abort",
              () => {
                childAborted = true;
              },
              { once: true },
            );
            signals.fire(signal);
            return { kind: "fell-through" };
          },
          handback: async () => ({ kind: "done" }),
        } satisfies LeanHandlers,
      });
      return { summary: `signal ${signal}`, result };
    };
    const first = await runWorkLeanVerb(
      ["2839"],
      { repoRoot: dir, host },
      run,
      undefined,
      undefined,
      signals as LeanSignalTarget,
    );
    const stopped = loadRun(dir, 2839);
    assert(first.exitCode === 21, `${signal} publishes 21 through the lean verb`);
    assert(first.doc?.exitCode === 21, `${signal} document carries 21`);
    assert(issue(first.doc).status === "interrupted", `${signal} projects interrupted status`);
    assert(issue(first.doc).resumable === true, `${signal} publishes resumable true`);
    assert(childAborted, `${signal} aborts the run's childSignal`);
    assert(stopped?.result === undefined, `${signal} leaves no terminal result`);
    assert(stopped?.stopCode === 21, `${signal} records stopCode 21`);
    assert(
      stopped?.steps.find((s) => s.state === "direct")?.outcome === undefined,
      `${signal} leaves the trailing step undecided`,
    );
    assert(signals.size === 0, `${signal} handlers are removed after the run`);
    const projected = await projectIssueFromRecords(dir, 2839);
    assert(
      projected.entry.exitCode === 21 && projected.entry.resumable === true,
      `${signal} crash projection keeps the resumable signal answer`,
    );

    const second = await runWorkLeanVerb(
      ["2839"],
      { repoRoot: dir, host },
      async (repoRoot, issueNumber, opts) => {
        const result = await runLean({
          repoRoot,
          issue: issueNumber,
          childSignal: opts?.childSignal,
          seed,
          handlers: {
            ready: async () => {
              throw new Error("ready must not be replayed");
            },
            direct: async () => ({ kind: "fell-through" }),
            handback: async () => ({ kind: "done" }),
          } satisfies LeanHandlers,
        });
        return { summary: "resumed", result };
      },
      undefined,
      undefined,
      fakeSignals() as LeanSignalTarget,
    );
    const finished = loadRun(dir, 2839);
    assert(
      second.exitCode === 10 && second.exitCode !== 21,
      `${signal} rerun derives its own code`,
    );
    assert(finished?.result?.code === 10, `${signal} rerun stamps its own result`);
    assert(finished?.stopCode === undefined, `${signal} rerun clears the old stop marker`);
  } finally {
    cleanup();
  }
}

assert(
  JSON.stringify(Object.keys(EXIT_CODES).sort()) ===
    JSON.stringify(["handed-back", "landed", "not-ready"]),
  "the machine keeps exactly its three terminal exit codes",
);

{
  const signals = fakeSignals();
  const arm = armLeanSignals(signals as LeanSignalTarget);
  const originalKill = process.kill;
  let killed = false;
  process.kill = (() => {
    killed = true;
    return true;
  }) as typeof process.kill;
  try {
    signals.fire("SIGHUP");
    assert(arm.signal.aborted, "the injected signal target aborts the arm");
    assert(!killed, "the lean signal arm issues no process or group kill");
  } finally {
    process.kill = originalKill;
    arm.disarm();
  }
}

{
  const malformed = fakeRun({ code: 21, state: "handed-back" });
  malformed.run.stopCode = 21;
  const out = await runWorkLeanVerb(
    ["2839"],
    { repoRoot: process.cwd(), host },
    async () => ({ summary: "malformed", result: malformed }),
    undefined,
    undefined,
    fakeSignals() as LeanSignalTarget,
  );
  assert(out.exitCode === 30, "a stamped result with a mismatched signal code is rejected");
}

for (const [label, mutate] of [
  [
    "a stop marker beside a stamped result",
    (result: ReturnType<typeof fakeRun>) => {
      result.run.stopCode = 21;
    },
  ],
  [
    "a nested terminal result with another code",
    (result: ReturnType<typeof fakeRun>) => {
      result.run.result = { code: 0, reason: "bad" };
    },
  ],
] as const) {
  const malformed = fakeRun({ code: 10, state: "handed-back" });
  mutate(malformed);
  const out = await runWorkLeanVerb(
    ["2839"],
    { repoRoot: process.cwd(), host },
    async () => ({ summary: "malformed", result: malformed }),
    undefined,
    undefined,
    fakeSignals() as LeanSignalTarget,
  );
  assert(out.exitCode === 30, `${label} is rejected`);
}

{
  const { dir, cleanup } = tempDir();
  const originalOn = process.on;
  let installed = 0;
  process.on = function (signal, listener) {
    if ((LEAN_SIGNALS as readonly string[]).includes(signal)) installed++;
    return originalOn.call(this, signal, listener);
  } as typeof process.on;
  try {
    await runWorkLean(dir, 2839).catch(() => undefined);
    assert(installed === 0, "runWorkLean itself installs no lean signal handlers");
  } finally {
    process.on = originalOn;
    cleanup();
  }
}

{
  const originalOn = process.on;
  let installed = 0;
  process.on = function (signal, listener) {
    if ((LEAN_SIGNALS as readonly string[]).includes(signal)) installed++;
    return originalOn.call(this, signal, listener);
  } as typeof process.on;
  const commands = new Map<
    string,
    {
      handler: (args: string, ctx: { cwd: string; ui: { notify: () => void } }) => Promise<void>;
    }
  >();
  try {
    registerWorkLeanCommand({
      registerCommand: (name: string, command: never) => {
        commands.set(name, command as never);
      },
    } as never);
    installSlashRunForTests(async () => ({
      summary: "interactive",
      result: fakeRun({ code: 0, state: "landed" }),
    }));
    const ctx = { cwd: process.cwd(), ui: { notify: () => undefined } };
    await commands.get("work")?.handler("2839", ctx);
    await commands.get("work-lean")?.handler("2839", ctx);
    assert(installed === 0, "interactive slash commands install no lean signal handlers");
  } finally {
    installSlashRunForTests(undefined);
    process.on = originalOn;
  }
}

process.exit(failures());
