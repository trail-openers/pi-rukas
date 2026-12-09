#!/usr/bin/env bun
/**
 * #2954 — the EOF arm signals a LOST driver, never a courteous close.
 *
 * `armParentChannelExit` was armed for every child and listened to `close` on
 * the PARENT's own writable half. But closing our own half is what every normal
 * dispatch does on `agent_end` (`endStdin`): a courteous close, with the child
 * alive and Pi still shutting it down. The attack round reproduced exactly that
 * — `armed: true, term: 1, kill: 1` at a short grace — so the arm killed healthy
 * children, and it did so with `child.kill`, which strikes the LEADER only while
 * the child leads a group that needed the whole tree.
 *
 * Three cases, each one arm of the fix, each driven through a real child process
 * (a fake handle cannot prove a signal landed, and the whole finding is about
 * signals that did or did not go out):
 *
 *  1. LIVE PARENT KEEPS THE PIPE OPEN → no signal within the grace. The child is
 *     alive, the pipe is open, and the arm must be silent.
 *  2. COURTEOUS CLOSE (the parent ends its own half, as `endStdin` does) → no
 *     signal within the grace. This is the case the fix exists for.
 *  3. REAL LOSS (the parent's writable half is destroyed without closing it
 *     politely — what a killed driver leaves) → the child's GROUP is terminated,
 *     so its grandchild dies too, not just the leader.
 *
 * The arm is only installed for a child that leads its own group, which is what
 * `spawn.ts` decides; these cases arm it directly, having registered the child as
 * a group leader, so they test the arm's three behaviours under the shape the
 * spawn actually uses.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { armParentChannelExit } from "../src/child-parent-channel.ts";
import { noteParentClose } from "../src/spawn-stdin-close.ts";
import { registerChild } from "../src/spawn-kill.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exit = 1;
  }
}

const dir = mkdtempSync(path.join(tmpdir(), "parent-channel-2954-"));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * A child that leads its own group and waits, with a `sleep` grandchild so a
 * leader-only kill is distinguishable from a group kill.
 *
 * The leader is `sh`, which traps neither signal; the grandchild is the `sleep`
 * the arm must reach through the group. The child's stdin is a PIPE so the
 * parent owns one half of the channel and can close, destroy, or leave it open.
 */
function spawnGroupChild(): ChildProcess {
  const child = spawn("sh", ["-c", "sleep 300 & wait"], {
    cwd: dir,
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
  });
  registerChild(child, true);
  return child;
}

/** The children of `pid`, from the process table — the grandchildren a group
 * kill must take with the leader. Read through `ps --ppid`, which needs no
 * parsing of `/proc` and is what the sibling kill tests use for the same
 * question. */
function childrenOf(pid: number): number[] {
  const out = spawnSync("ps", ["--ppid", String(pid), "-o", "pid="], { encoding: "utf8" });
  return (out.stdout ?? "")
    .split("\n")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** Poll a predicate, bounded — a hung case is a `false`, never an infinite wait. */
async function until(pred: () => boolean, boundMs: number): Promise<boolean> {
  const end = Date.now() + boundMs;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(25);
  }
  return pred();
}

// The grace these cases arm with. Long enough that a case which must NOT signal
// can be judged (no signal at `SILENT_MS`), short enough that the signalling
// case lands inside a test budget.
const GRACE = 300;
const SILENT_MS = 700;

try {
  // ── 1. a live parent holding the pipe open → the arm is silent ─────────
  {
    const child = spawnGroupChild();
    armParentChannelExit(child, GRACE);
    await sleep(SILENT_MS);
    assert(alive(child.pid as number), "1: an open pipe leaves the child running");
    child.kill("SIGKILL");
    await until(() => !alive(child.pid as number), 3_000);
  }

  // ── 2. a courteous close (what endStdin does) → no signal ──────────────
  {
    const child = spawnGroupChild();
    armParentChannelExit(child, GRACE);
    // The parent's own ordered close, marked the way `parentEndStdin` marks it.
    noteParentClose(child, GRACE * 10);
    child.stdin?.end();
    await sleep(SILENT_MS);
    assert(
      alive(child.pid as number),
      "2: a courteous close does NOT signal a child Pi is still shutting down",
    );
    child.kill("SIGKILL");
    await until(() => !alive(child.pid as number), 3_000);
  }

  // ── 3. a real lost driver → the GROUP is terminated, grandchild included ─
  {
    const child = spawnGroupChild();
    const pid = child.pid as number;
    // Give the leader a moment to fork its `sleep`, then record the tree.
    await sleep(200);
    const grand = childrenOf(pid);
    assert(grand.length > 0, `3: the child leads a group with a grandchild (${grand.length})`);
    armParentChannelExit(child, GRACE);
    // Destroy the parent's writable half WITHOUT the courteous mark: the pipe
    // breaks and the child's read half sees EOF. This is what a driver killed
    // mid-dispatch leaves behind.
    child.stdin?.destroy();
    const leaderGone = await until(() => !alive(pid), 6_000);
    const groupGone = await until(() => grand.every((g) => !alive(g)), 6_000);
    assert(leaderGone, "3: a lost driver terminates the leader");
    assert(
      groupGone,
      "3: and the whole GROUP — the grandchild sleep died with its leader's group",
    );
    for (const g of grand) {
      try {
        process.kill(g, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

process.exit(exit);
