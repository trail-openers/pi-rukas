#!/usr/bin/env bun
/**
 * Regression pin for #2876 AC5: a cut and the existing dispatch cap must end
 * the whole process group, including a grandchild that ignores SIGTERM.
 * The current spawn layer already has the group reap; this row keeps that
 * behavior pinned rather than claiming a pre-fix reproduction.
 */

import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import {
  installExitKillSeam,
  settleChildExit,
  startExitWait,
} from "../src/spawn-exit-await-session.ts";
import { registerChild } from "../src/spawn-kill.ts";
import { killProcessTree } from "../src/spawn-kill.ts";
import { createWallClockBackstop } from "../src/spawn-supervision.ts";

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

interface Tree {
  child: ReturnType<typeof spawn>;
  grandchildPid: number;
  wait: ReturnType<typeof startExitWait>;
  stop: () => void;
}

async function makeTree(): Promise<Tree> {
  const child = spawn(process.execPath, ["-e", SCRIPT], {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  registerChild(child, true);
  const wait = startExitWait(child, installExitKillSeam(child));
  const grandchildPid = await new Promise<number>((resolve, reject) => {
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
  return { child, grandchildPid, wait, stop: () => undefined };
}

function gone(pid: number): boolean {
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

async function finish(tree: Tree, label: string): Promise<void> {
  const started = Date.now();
  const settled = await settleChildExit(tree.child, tree.wait);
  assert(Date.now() - started < 15_000, `${label}: exit wait is bounded`);
  assert(settled[0] !== null || settled[1] !== null, `${label}: child exit is observed`);
  assert(gone(tree.grandchildPid), `${label}: grandchild is gone after SIGKILL/reap`);
}

{
  const tree = await makeTree();
  killProcessTree(tree.child);
  await finish(tree, "grace cut");
}

{
  const tree = await makeTree();
  const stop = createWallClockBackstop({
    child: tree.child,
    timeoutMs: 20,
    onTimeout: () => false,
  });
  tree.stop = stop;
  await finish(tree, "dispatch cap");
  stop();
}

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-straggler-process-tree`);
process.exit(exit);
