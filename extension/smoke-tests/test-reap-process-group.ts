#!/usr/bin/env bun
/**
 * The group settle is a bounded poll, not a fixed delay, and the session
 * fallback asks ps for only the session being reaped.
 */
import { mock } from "bun:test";
import { spawn } from "node:child_process";

let exitCode = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exitCode = 1;
  }
}

const psCalls: string[][] = [];
mock.module("node:child_process", () => ({
  execFileSync: (_file: string, args: readonly string[]) => {
    psCalls.push([...args]);
    return "";
  },
}));
const { reapProcessGroup, registerChild } = await import("../src/spawn-kill.ts");
const children: Array<ReturnType<typeof spawn>> = [];

function groupChild(source: string): { child: ReturnType<typeof spawn>; pid: number } {
  const child = spawn(process.execPath, ["-e", source], { detached: true, stdio: "ignore" });
  children.push(child);
  registerChild(child, true);
  return { child, pid: child.pid ?? -1 };
}

function assertSessionScan(pid: number, label: string): void {
  assert(psCalls.length > 0, `${label}: ps was called`);
  for (const args of psCalls) {
    assert(
      args.length === 4 &&
        args[0] === "-s" &&
        args[1] === String(pid) &&
        args[2] === "-o" &&
        args[3] === "pid=,sid=,stat=",
      `${label}: ps selects only the child session`,
    );
  }
}

function cleanup(child: ReturnType<typeof spawn>): void {
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    /* already gone */
  }
}

try {
  // A live group that exits on its own must be polled, not killed or left for
  // the full settle delay to expire.
  {
    psCalls.length = 0;
    const { child, pid } = groupChild("setTimeout(() => process.exit(0), 30)");
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const started = Date.now();
    const reaped = await reapProcessGroup(child);
    const elapsed = Date.now() - started;
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 500))]);
    assert(reaped, "live group: the naturally exiting group is reaped");
    assert(elapsed < 150, `live group: settle returns before the 150ms bound (${elapsed}ms)`);
    assert(child.exitCode === 0 && child.signalCode === null, "live group: it exited on its own");
    assertSessionScan(pid, "live group");
    cleanup(child);
  }

  // An already-gone group needs no settle wait at all, but its session still
  // gets the narrow fallback scan so a different group in that session is not
  // overlooked.
  {
    psCalls.length = 0;
    const { child, pid } = groupChild("process.exit(0)");
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const started = Date.now();
    const reaped = await reapProcessGroup(child);
    const elapsed = Date.now() - started;
    assert(reaped, "gone group: the reap reports success");
    assert(elapsed < 150, `gone group: no fixed settle delay (${elapsed}ms)`);
    assertSessionScan(pid, "gone group");
    cleanup(child);
  }
} finally {
  for (const child of children) cleanup(child);
  mock.restore();
}

process.exit(exitCode);
