/**
 * spawn-kill — terminate a spawned child AND every process it forked (#1024).
 *
 * A group child is spawned `detached: true`, which makes it the leader of
 * its own process group. `process.kill(-pid, sig)` then
 * reaches the whole tree: the `sleep` a shell backgrounded, the ssh a git call
 * spawned. `child.kill()` signals the leader alone, so a grandchild survived
 * every abort, timeout and inactivity kill and was orphaned.
 *
 * A child leads its own group when the caller asks (`processGroup`, the
 * headless runner) or when this process has no terminal on stdin (#1260):
 * `pi --mode rpc` driven by a factory, a pipe, a CI job. Without a terminal
 * there is no foreground process group for a child to share, and a kill that
 * reaches only the leader orphans the test suite its bash tool started, which
 * then keeps writing into a worktree the retry has already reset. An
 * interactive Pi session keeps its children in the terminal's foreground
 * process group, so Ctrl-C reaches them as it always did; for those, a kill
 * signals the leader handle alone. `leadsProcessGroup` is that one decision.
 *
 * A group is outside the terminal's reach, so the parent reaps live groups as
 * it goes: on `exit` (`armGroupReaper`, idempotent across extension reloads)
 * and just before a fatal signal is re-raised (exit-cause.ts). A parent ended
 * by SIGKILL cannot reap; its rpc children still exit on stdin EOF.
 *
 * The group decision is made once, at spawn time, and stored on the child
 * handle (`registerChild`). Every kill site then reads that one policy through
 * `killProcessTree(child)`; no caller restates it. Group children are tracked
 * so the runner can reap them on exit.
 *
 * Escalation: SIGTERM first, then SIGKILL after a grace period. A group kill
 * uses KILL_GRACE_MS and keeps its timer ref'd (the runner must not exit before
 * the group is gone); an interactive kill keeps the 5 s escalation, unref'd.
 * The escalation fires even when the leader has already exited, because its
 * descendants may still be running. If the group is already gone (ESRCH) we
 * fall back to the leader handle, which is a no-op for an exited child.
 *
 * Normal exit is untouched: nothing here runs unless a kill was requested.
 */

import type { ChildProcess } from "node:child_process";
import { traceWarn } from "./trace.ts";

/** Grace between SIGTERM and SIGKILL for a process group (headless). */
export const KILL_GRACE_MS = 2_000;

/** Grace between SIGTERM and SIGKILL for a lone leader (interactive). */
export const INTERACTIVE_KILL_GRACE_MS = 5_000;

/**
 * #1260 — whether a child spawned now leads its own process group: when the
 * caller asks, or when stdin is not a terminal (see the module doc).
 */
export function leadsProcessGroup(requested: boolean | undefined): boolean {
  return requested === true || process.stdin.isTTY !== true;
}

/** Spawn options for a child: its own process group when `leadsProcessGroup` says so. */
export function groupSpawnOpts(processGroup: boolean): { detached: boolean } {
  return { detached: processGroup };
}

/** The group decision recorded for each child at spawn time. */
const groupPolicy = new WeakMap<ChildProcess, boolean>();

/** Group children still running, so the headless runner can reap them on exit. */
const liveGroups = new Set<ChildProcess>();

/**
 * The LAST live child handle each key was seen at, so a kill aimed at a key can
 * reach the process rather than a pid recorded elsewhere.
 *
 * A run records one pid — the process that created its lock — and that pid is not
 * the child. Killing the recorded pid of a run whose child outlived its driver is
 * how a detached develop child kept working after being "killed": nobody
 * signalled it. The registry keeps the handle of the child it actually launched,
 * and a kill of the key goes to the group this map names.
 *
 * Keyed by the caller's id, the same id `childHandles` uses for a child that owns
 * no job, and `registerChildHandle` — not this module — decides when a key's
 * child is over: a settled dispatch has nothing left to signal.
 */
const liveByKey = new Map<string, ChildProcess>();

/** Signal the process group this key's live child leads, or its leader alone. */
export function killKeyedChild(key: string, signal: NodeJS.Signals): boolean {
  const child = liveByKey.get(key);
  if (child === undefined) return false;
  signalChild(child, signal, isGroupChild(child));
  return true;
}

/**
 * Record a child as the live child of one registry key (see `liveByKey`). The
 * call site is the spawn's own stdin hand-off, so the key is one the kill surface
 * already accepts; `unregisterKeyedChild` clears it when the dispatch settles.
 */
export function registerKeyedChild(key: string, child: ChildProcess): void {
  liveByKey.set(key, child);
}

/** Drop a key's live child — the dispatch settled, so there is nothing to signal. */
export function unregisterKeyedChild(key: string): void {
  liveByKey.delete(key);
}

/** The keys with a live child — the drain set a test's registry reset uses. */
export function liveKeyedChildIds(): string[] {
  return [...liveByKey.keys()];
}

/**
 * Record a child's group policy at spawn time. A group child is also tracked
 * until it exits (see killLiveProcessGroups). Call before any kill can happen.
 */
export function registerChild(child: ChildProcess, processGroup: boolean): void {
  groupPolicy.set(child, processGroup);
  if (!processGroup) return;
  liveGroups.add(child);
  child.once("exit", () => liveGroups.delete(child));
}

/** True when the child was registered as a process-group leader. */
export function isGroupChild(child: ChildProcess): boolean {
  return groupPolicy.get(child) === true;
}

function signalGroupPid(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false; // Group already gone (ESRCH), or the platform has no process groups.
  }
}

function signalChild(child: ChildProcess, signal: NodeJS.Signals, processGroup: boolean): void {
  if (processGroup && child.pid !== undefined && signalGroupPid(child.pid, signal)) return;
  // Not a group leader, no pid, or the group is already gone: signal the leader handle.
  try {
    child.kill(signal);
  } catch {
    // Leader already reaped — nothing left to signal.
  }
}

/**
 * #1863 hotfix — the kill SEAM. `awaitExitWithin` must start its grace when a
 * kill happens, not when the spawn began, and the only signal that covers every
 * kill path is this function: the wall-clock backstop, Pi's user-cancel, the
 * inactivity and tool-inactivity polls, the loop and token-budget caps, the
 * per-child run bound (its kill, its settled-child reap and its backstop
 * takeover) and the #1827 reviewer bounds ALL end a child by calling here. An
 * observer installed per spawn therefore cannot miss a supervisor the way a
 * list of kill flags does, because there is no kill that goes around this line.
 *
 * No observer is installed for a child nobody is waiting on (a bare
 * `killProcessTree` from a test, or from the group reaper, is then just a kill).
 * An observer that throws never delays a SIGTERM — the failure is traced so a
 * broken seam is visible rather than silent, and swallowed so it cannot cost the
 * child its signal.
 */
const killSeam = new WeakMap<ChildProcess, () => void>();

/**
 * Install (or replace) the observer that a kill of THIS child notifies.
 *
 * ORDERING IS LOAD-BEARING: call this immediately after `registerChild`, BEFORE
 * any supervisor (the wall-clock backstop, the caps stack, the child bound, the
 * inactivity poll, the abort arm) is armed. A timer armed before the seam exists
 * can fire its kill — and its SIGKILL escalation — into a child nobody is
 * watching, and the dispatch waiting on it waits forever (#1863).
 */
export function installKillSeam(child: ChildProcess, notify: () => void): void {
  killSeam.set(child, notify);
}

/**
 * SIGTERM the child (its whole group when it was registered as one), SIGKILL
 * after the policy's grace period.
 */
export function killProcessTree(child: ChildProcess): void {
  // First: tell the dispatch that is waiting for this child to exit that it is
  // now entitled to stop waiting (#1863 hotfix).
  try {
    killSeam.get(child)?.();
  } catch (err) {
    /* attribution is never allowed to delay the signal below, but a broken seam
     * is worth seeing in the trace rather than disappearing into a bare catch. */
    traceWarn(`spawn-kill: kill-seam observer threw for child ${child.pid ?? "?"}: ${String(err)}`);
  }
  const group = isGroupChild(child);
  signalChild(child, "SIGTERM", group);
  const escalate = setTimeout(
    () => signalChild(child, "SIGKILL", group),
    group ? KILL_GRACE_MS : INTERACTIVE_KILL_GRACE_MS,
  );
  if (!group) escalate.unref();
}

const REAPER = Symbol.for("pi-rukas.spawn-kill.group-reaper");

/**
 * #1260 — reap live groups when this process exits. One listener per process:
 * a reloaded extension replaces the previous module copy's listener.
 */
export function armGroupReaper(): void {
  const slot = globalThis as { [REAPER]?: () => void };
  const prev = slot[REAPER];
  if (prev) process.removeListener("exit", prev);
  slot[REAPER] = killLiveProcessGroups;
  process.on("exit", killLiveProcessGroups);
}

/**
 * Synchronously SIGKILL every tracked group. For the runner's `exit` and
 * SIGHUP handlers, and the extension's `exit` hook (index.ts), where no
 * timer can run.
 */
export function killLiveProcessGroups(): void {
  for (const child of liveGroups) {
    if (child.pid !== undefined) signalGroupPid(child.pid, "SIGKILL");
  }
  liveGroups.clear();
}
