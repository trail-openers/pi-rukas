#!/usr/bin/env bun
/**
 * Regression pin for #2876 AC5: a grace cut and the dispatch cap must end the
 * whole process group, including a grandchild that ignores SIGTERM. Both rows
 * enter through runInvestigation and its dispatch options; the fake dispatch
 * uses the real abort, wall-clock, exit-wait and process-group reap seams.
 */

import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  PLAN_DISPATCH_TIMEOUT_MS,
  runInvestigation,
} from "../src/plan-investigate.ts";
import {
  installExitKillSeam,
  settleChildExit,
  startExitWait,
} from "../src/spawn-exit-await-session.ts";
import { registerChild } from "../src/spawn-kill.ts";
import { attachAbortKill, createWallClockBackstop } from "../src/spawn-supervision.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const SCRIPT = `
  const { spawn } = require("node:child_process");
  const grandchild = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: "ignore" });
  console.log("GRAND " + grandchild.pid);
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 1000);
`;

const VALID = [
  {
    name: "report_plan_item",
    arguments: { kind: "edge-case", text: "delivered surface", angle: "x" },
  },
];

interface FakeDispatchOptions {
  signal?: AbortSignal;
  processGroup?: boolean;
  timeoutMs?: number;
}

interface Tree {
  child: ChildProcess;
  grandchildPid: () => number | undefined;
  done: Promise<DispatchResult>;
  settled: () => boolean;
}

function startTree(
  opts: FakeDispatchOptions,
  capMs: number,
  onReady: () => void,
): Tree {
  // The test deliberately keys detachment off the option under test. Removing
  // processGroup from plan-investigate therefore leaves a grandchild behind.
  const group = opts.processGroup === true;
  const child = spawn(process.execPath, ["-e", SCRIPT], {
    detached: group,
    stdio: ["ignore", "pipe", "pipe"],
  });
  registerChild(child, group);
  const exitKillSeam = installExitKillSeam(child);
  const exitWait = startExitWait(child, exitKillSeam);
  const stopCap = createWallClockBackstop({
    child,
    timeoutMs: capMs,
    onTimeout: () => false,
  });
  const detachAbort = attachAbortKill(child, opts.signal, () => undefined);
  let grandchildPid: number | undefined;
  let settled = false;
  const done = (async (): Promise<DispatchResult> => {
    try {
      grandchildPid = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("grandchild did not start")), 3000);
        child.stdout?.on("data", (chunk) => {
          const match = /GRAND (\d+)/.exec(String(chunk));
          if (!match) return;
          clearTimeout(timer);
          resolve(Number(match[1]));
        });
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
      onReady();
      const [exitCode] = await settleChildExit(child, exitWait);
      return {
        role: "explore",
        ok: false,
        text: "",
        toolUses: [],
        ms: 0,
        exitCode: exitCode ?? 137,
        killCause: capMs < 1000 ? "timeout" : "abort",
      };
    } finally {
      stopCap();
      detachAbort();
      settled = true;
    }
  })();
  void done.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  return {
    child,
    grandchildPid: () => grandchildPid,
    done,
    settled: () => settled,
  };
}

function gone(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    const stat = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return stat === "" || stat.startsWith("Z");
  } catch {
    return true;
  }
}

async function bounded<T>(promise: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new Error(`process-tree row exceeded ${ms}ms`));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function cleanup(trees: Tree[]): Promise<void> {
  for (const tree of trees) {
    for (const pid of [tree.child.pid, tree.grandchildPid()]) {
      if (pid !== undefined && !gone(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // The process exited between the probe and the signal.
        }
      }
    }
    await tree.done.catch(() => undefined);
  }
}

async function exercise(mode: "grace" | "cap"): Promise<void> {
  const trees: Tree[] = [];
  const seen: { timeoutMs?: number; processGroup?: boolean } = {};
  const controller = new AbortController();
  let readyResolve!: () => void;
  const ready = new Promise<void>((resolve) => {
    readyResolve = resolve;
  });
  const dispatch = ((
    _pi: unknown,
    spec: { prompt: string },
    opts?: FakeDispatchOptions,
  ) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0, role: "explore", text: "prose" };
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return Promise.resolve({ ...base, text: "DUPLICATE_RISK: none" });
    }
    const angle = /INVESTIGATION \(angle: ([^,]+),/.exec(spec.prompt)?.[1];
    if (angle !== "test-surface") return Promise.resolve({ ...base, toolUses: VALID });
    seen.timeoutMs = opts?.timeoutMs;
    seen.processGroup = opts?.processGroup;
    const tree = startTree(opts ?? {}, mode === "cap" ? 250 : 5000, () => readyResolve());
    trees.push(tree);
    return tree.done;
  }) as never;

  try {
    const investigation = runInvestigation(dispatch, {} as never, {
      type: "bug",
      descriptor: `exercise the ${mode} process-tree path in extension/src/plan-investigate.ts`,
      repoRoot: process.cwd(),
      inv: { memory: [], related: [], errors: [] },
      priorContext: [],
      codeIdentifiers: [],
      statFn: async () => ({}),
      signal: controller.signal,
      straggler:
        mode === "grace"
          ? {
              graceMs: 10,
              wait: async (ms) => {
                await ready;
                await new Promise((resolve) => setTimeout(resolve, ms));
              },
            }
          : { graceMs: "off" },
    });
    const result = await bounded(investigation, 10_000, () => controller.abort());
    const tree = trees[0];
    assert(seen.timeoutMs === PLAN_DISPATCH_TIMEOUT_MS, `${mode}: dispatch cap option reaches the child`);
    assert(seen.processGroup === true, `${mode}: angle dispatch requests a process group`);
    assert(tree !== undefined, `${mode}: the held angle spawned its fake child`);
    if (tree) {
      const returnedBeforeExit = !tree.settled();
      const grandchildAliveAtReturn =
        tree.grandchildPid() !== undefined && !gone(tree.grandchildPid());
      if (!tree.settled()) await tree.done.catch(() => undefined);
      assert(!returnedBeforeExit, `${mode}: the barrier waits for dispatch exit`);
      assert(!grandchildAliveAtReturn, `${mode}: no grandchild survives the returned barrier`);
      assert(
        gone(tree.child.pid) && gone(tree.grandchildPid()),
        `${mode}: child and grandchild are gone after bounded escalation/reap`,
      );
      if (mode === "grace") {
        assert(
          result.findings.some((f) => f.failure?.includes("angle cut short")),
          "grace: the real investigation returns a cut finding",
        );
      } else {
        assert(
          result.findings.some((f) => f.failure?.includes("dispatch failed")),
          "cap: the real investigation returns the dispatch-failure finding",
        );
      }
    }
  } catch (error) {
    assert(false, `${mode}: ${String(error)}`);
  } finally {
    controller.abort();
    await cleanup(trees);
  }
}

await exercise("grace");
await exercise("cap");

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-straggler-process-tree`);
process.exit(exit);
