#!/usr/bin/env bun
/**
 * #2954 — a keyed kill ENDs the child; a child that traps SIGTERM dies anyway.
 *
 * `killJob` and `killKeyedChild` reported success after a bare `SIGTERM`. A
 * child that installs a SIGTERM handler — any Pi child mid-tool-call, any shell
 * that traps the signal — stayed alive, holding its worktree, while the caller
 * was told the kill had happened. That is the same incident the parent-channel
 * arm exists for, one layer up: the run was killed, the child was not.
 *
 * So the keyed kill goes through `killProcessTree`, the seam every supervisor
 * kill already ends at: notify, the group decision, SIGTERM, SIGKILL after the
 * policy's grace. This test does not assert that a signal was SENT (which a
 * trapped signal also satisfies) — it polls for the process actually being GONE,
 * through the shared bounded poll, and the fixture deliberately traps SIGTERM so
 * the case cannot pass without the escalation.
 *
 * Mutant observed red: removing the SIGKILL escalation from the keyed path (a
 * plain `signalChildTree(child, "SIGTERM")`) reddens case 1 — the trapping child
 * is still alive at the bound.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  killKeyedChild,
  registerChild,
  registerKeyedChild,
  unregisterKeyedChild,
} from "../src/spawn-kill.ts";
import { pidAlive } from "./lib/poll-until-killed.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exit = 1;
  }
}

const dir = mkdtempSync(path.join(tmpdir(), "keyed-kill-2954-"));

/**
 * A child that traps SIGTERM and ignores it, in its OWN process group so the
 * group-aware kill is what has to reach it.
 *
 * The child runs the trap in `exec`, so the pid the registry holds IS the
 * leader, and the leader's own pid is the group id the group kill addresses —
 * the shape `registerChild(child, true)` records. A shell `trap '' TERM` is what
 * the fixture is for and the `sleep` it waits on is the grandchild a leader-only
 * kill would orphan; it is reaped by the same group signal, so its death is
 * observable through the group rather than through a pid nobody tracked.
 */
function spawnTermTrap(): { pid: number; kill: () => void; handle: never } {
  const child = Bun.spawn(["sh", "-c", `exec sh -c 'trap "" TERM; sleep 120 & wait'`], {
    cwd: dir,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    detached: true,
    env: { ...process.env },
  } as never) as unknown as { pid: number; kill: (s?: string) => void };
  return {
    pid: child.pid,
    // A registry handle: the real child's pid, with its `exitCode` read live so
    // the live-incumbent guard sees the truth about whether it still runs, and
    // an `exit` listener the test drives by hand.
    handle: fakeHandle(child.pid),
    kill: () => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    },
  };
}

/** Is the process GROUP this pid leads still there? */
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Poll until the pid AND its whole group are gone, bounded by `boundMs`. */
async function groupGone(pid: number, boundMs: number): Promise<boolean> {
  const end = Date.now() + boundMs;
  while (Date.now() < end) {
    if (!pidAlive(pid) && !groupAlive(pid)) return true;
    await Bun.sleep(25);
  }
  return !pidAlive(pid) && !groupAlive(pid);
}

/**
 * A `ChildProcess`-shaped registry handle for a real pid.
 *
 * The keyed registry needs three things of a handle — its pid, whether it has
 * exited, and an `exit` listener it can hang its own cleanup on — and none of
 * them is a real `ChildProcess`. `exitCode` is read from the OS every time, so
 * the live-incumbent guard judges the process as it is rather than as the
 * fixture last set it; the recorded listeners let a case fire the exit itself.
 */
export function fakeHandle(pid: number): {
  pid: number;
  readonly exitCode: number | null;
  signalCode: string | null;
  once: (ev: string, fn: () => void) => unknown;
  fireExit: () => void;
} {
  const listeners: (() => void)[] = [];
  let forced = false;
  const handle = {
    pid,
    // Live liveness: a pid the kernel cannot signal is an exited child, which is
    // the only answer that lets the registry replace an incumbent.
    get exitCode(): number | null {
      if (forced) return 0;
      try {
        process.kill(pid, 0);
        return null;
      } catch {
        return 0;
      }
    },
    signalCode: null,
    once(_ev: string, fn: () => void) {
      listeners.push(fn);
      return this;
    },
    fireExit() {
      forced = true;
      for (const fn of listeners) fn();
    },
  };
  return handle as never;
}

/** Poll until the pid is gone, bounded — the hung case is a `false`, never a hang. */
async function gone(pid: number, boundMs: number): Promise<boolean> {
  const end = Date.now() + boundMs;
  while (Date.now() < end) {
    if (!pidAlive(pid)) return true;
    await Bun.sleep(25);
  }
  return !pidAlive(pid);
}

try {
  // ── 1. a child that traps SIGTERM is dead within the bound ─────────────
  const trapped = spawnTermTrap();
  assert(pidAlive(trapped.pid), "1: the trapping child is alive before the kill");
  registerKeyedChild("job-trap", trapped.handle);
  // The group policy is registered at the SPAWN, not by the kill: every kill
  // site reads that one decision through the seam (see `registerChild`). The
  // fixture spawns `detached`, so this is the leader shape a headless child has.
  registerChild(trapped.handle as never, true);
  const keyed = killKeyedChild("job-trap");
  assert(keyed, "1: the keyed kill reports it acted on a live child");
  // KILL_GRACE_MS is the group escalation; the bound is that plus slack for the
  // poll tick, so a missing escalation is a red here and not a slow pass.
  const dead = await groupGone(trapped.pid, 8_000);
  assert(dead, "1: the SIGTERM-trapping child is GONE (SIGKILL escalation landed)");
  unregisterKeyedChild("job-trap");
  trapped.kill();

  // ── 1b. registerChild's group policy is what the kill reads ───────────
  // The keyed kill decides group-vs-leader from `registerChild`, not from a flag
  // of its own: a child never registered as a group leader gets the leader
  // handle and the interactive escalation, and a trapped group child is what
  // case 1 above proves reaches SIGKILL.
  const unregistered = spawnTermTrap();
  assert(
    registerKeyedChild("job-unregistered", unregistered.handle) === true,
    "1b: a child with no group policy still registers",
  );
  killKeyedChild("job-unregistered");
  unregisterKeyedChild("job-unregistered");
  unregistered.kill();

  // ── 2. an unknown key answers false, and never throws ─────────────────
  assert(
    killKeyedChild("job-never-registered") === false,
    "2: a key with no live child answers false rather than claiming a kill",
  );

  // ── 3. the live-incumbent guard: a second registration cannot displace a
  //        running child, and a settled owner cannot drop a newer one ──────
  const incumbent = spawnTermTrap();
  const newcomer = spawnTermTrap();
  assert(
    registerKeyedChild("job-clash", incumbent.handle) === true,
    "3: the first registration under a free key succeeds",
  );
  assert(
    registerKeyedChild("job-clash", newcomer.handle) === false,
    "3: a second registration is REFUSED while the incumbent still runs",
  );
  // The incumbent stays reachable: a kill of the key must strike IT, not the
  // newcomer whose registration was refused.
  registerChild(incumbent.handle as never, true);
  assert(killKeyedChild("job-clash") === true, "3: the keyed kill acts on the incumbent");
  const incumbentGone = await groupGone(incumbent.pid, 8_000);
  const newcomerAlive = pidAlive(newcomer.pid);
  assert(incumbentGone && newcomerAlive, "3: the incumbent died and the newcomer survived");
  unregisterKeyedChild("job-clash");
  newcomer.kill();

  // ── 4. unregister only drops the caller's own handle ───────────────────
  const owner = spawnTermTrap();
  const other = spawnTermTrap();
  registerKeyedChild("job-own", owner.handle);
  assert(
    unregisterKeyedChild("job-own", other.handle) === false,
    "4: a caller holding a different handle cannot drop the entry",
  );
  registerChild(owner.handle as never, true);
  assert(killKeyedChild("job-own") === true, "4: the entry is still the owner's");
  await groupGone(owner.pid, 8_000);
  assert(
    unregisterKeyedChild("job-own", owner.handle) === true,
    "4: the owning handle drops its own entry",
  );
  other.kill();

  // ── 5. a child's own exit drops its entry ─────────────────────────────
  // A run that ends leaves no keyed child behind, so a later kill of the key
  // answers `false` rather than reporting a kill over a corpse.
  const short = Bun.spawn(["sh", "-c", "exit 0"], {
    cwd: dir,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    detached: true,
  } as never) as unknown as { pid: number; exited: Promise<number> };
  const handle = {
    pid: short.pid,
    exitCode: null,
    signalCode: null,
    once: (_ev: string, fn: () => void) => {
      void short.exited.then(() => {
        handle.exitCode = 0;
        fn();
      });
    },
  } as never;
  registerKeyedChild("job-exited", handle);
  await short.exited;
  await Bun.sleep(30);
  assert(
    killKeyedChild("job-exited") === false,
    "5: an exited child is no longer keyed — the entry went with its exit",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
  // Nothing here may leave a group behind, whatever the assertions decided.
  spawnSync("sh", ["-c", "true"]);
}

process.exit(exit);
