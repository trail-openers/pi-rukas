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
 * `killProcessTree` is fire-and-forget, and for a KILL that is right — nobody
 * is waiting for the tree, they are waiting for the child's own exit. Where a
 * caller must not return while the group still lives (spawn's teardown before
 * it deletes the child's scratch dir) it awaits `reapProcessGroup` instead: it
 * waits for the group to be gone, and past that window only for a group
 * membership nobody alive can join, where it warns by name and lets the caller
 * clean up anyway.
 *
 * Normal exit is untouched: nothing here runs unless a kill was requested.
 */

import { type ChildProcess, execFileSync } from "node:child_process";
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

/**
 * Signal the process group this key's live child leads, or its leader alone.
 *
 * The escalation is the reason this exists beside `signalChildTree`: a child
 * that traps SIGTERM is not stopped by being asked politely, and a caller that
 * reports "killed" after one ignorable signal is the failure this module keeps
 * being called for. `killProcessTree` is the seam every supervisor kill ends at
 * (its jsdoc is the contract), and a keyed kill is the same act aimed at a key
 * instead of a handle, so it goes through the same seam: notify, group
 * decision, SIGTERM, SIGKILL after the policy's grace.
 */
export function killKeyedChild(key: string): boolean {
  const child = liveByKey.get(key);
  if (child === undefined) return false;
  // There is exactly one intent on this surface — end the child — and that is
  // what the seam below performs: seam notify, the group decision, SIGTERM,
  // then SIGKILL after the policy's grace. A bare signal here was the bug: a
  // child that traps SIGTERM stayed alive while the caller was told "killed".
  killProcessTree(child);
  return true;
}

/**
 * Record a child as the live child of one registry key (see `liveByKey`). The
 * call site is the spawn's own stdin hand-off, so the key is one the kill surface
 * already accepts; `unregisterKeyedChild` clears it when the dispatch settles.
 *
 * A LIVE INCUMBENT IS KEPT, not replaced (the same rule `startBatch` applies to
 * `childHandles`): a second registration under a key that still names a running
 * child would silently make the first child unkillable — nobody would hold its
 * handle and a kill of the key would reach the newcomer. The loser of the
 * collision is reported by `false` so the caller can log it; the incumbent stays
 * reachable. An incumbent that has already exited is a corpse and is replaced.
 *
 * `false` also answers a call with no child at all: the parameter is required by
 * every `onStdin` signature, but the seam reaches this side of it through callers
 * that have no process to hand over, and a registration of `undefined` would be
 * an entry no kill can signal.
 */
export function registerKeyedChild(key: string, child: ChildProcess | undefined): boolean {
  if (child === undefined) return false;
  const incumbent = liveByKey.get(key);
  if (incumbent !== undefined && incumbent !== child && stillRunning(incumbent)) return false;
  liveByKey.set(key, child);
  // A child that exits on its own leaves nothing to signal, and a key whose
  // entry outlives its process is a stale target: a later kill of the key would
  // report success over a corpse and hide a real child that registered under
  // the same key in the meantime.
  child.once("exit", () => {
    if (liveByKey.get(key) === child) liveByKey.delete(key);
  });
  return true;
}

/** Has this child not exited yet? (`exitCode`/`signalCode` are set by the exit.) */
function stillRunning(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

/**
 * Drop a key's live child — the dispatch settled, so there is nothing to signal.
 *
 * `expectedChild` is the caller's OWN handle and the entry is deleted only when
 * the map still holds that handle. A late settle must name that handle: without
 * it, the entry a NEWER child registered under the same key could be deleted,
 * leaving the newer child — the one still running — unkillable. A release
 * without an expected handle refuses instead of guessing which child owns the key.
 */
export function unregisterKeyedChild(key: string, expectedChild?: ChildProcess): boolean {
  const current = liveByKey.get(key);
  if (current === undefined || expectedChild === undefined || current !== expectedChild) {
    return false;
  }
  liveByKey.delete(key);
  return true;
}

/** The keys with a live child. */
export function liveKeyedChildIds(): string[] {
  return [...liveByKey.keys()];
}

/** Forcibly drain every registry entry for a test reset. */
export function dropAllKeyedChildren(): void {
  liveByKey.clear();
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
 * One signal, delivered the way a kill of this child has always been delivered:
 * to the whole group when the child leads one, and to the leader handle
 * otherwise (the same decision `killProcessTree` makes, read from the same
 * registration).
 *
 * Exported for the callers that owe a single named signal rather than the
 * SIGTERM→SIGKILL sequence — the parent-channel arm, which has its own two
 * waits and must not be handed a third. A caller that reaches for this instead
 * of `child.kill` is a caller that stops orphaning grandchildren.
 */
export function signalChildTree(child: ChildProcess, signal: NodeJS.Signals): void {
  signalChild(child, signal, isGroupChild(child));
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

/**
 * How long a reaping caller waits for a group to die, past the SIGKILL arm.
 * SIGKILL is not catchable, so this covers only the window between the signal
 * landing and the kernel tearing the processes down — the margin `killProcessTree`
 * alone never waits for.
 */
const GROUP_REAP_WAIT_MS = 1_000;

/** How often a reaping caller re-probes the group while it is still there. */
const GROUP_REAP_POLL_MS = 50;

/** Upper bound for polling a just-exited leader's group before killing it.
 * A clean group can disappear during this window; a dirty one is signalled
 * when the window expires. */
const GROUP_REAP_SETTLE_MS = 150;

/** Is any process of this group still alive? Signal 0 probes without killing. */
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false; // ESRCH: no process of the group, or no process groups here.
  }
}

/**
 * The running processes of the session a detached child leads. A command under GNU `timeout` is in a
 * group of its own but keeps the session, also once it is re-parented. `ps -s`
 * keeps the scan scoped to that session instead of reading the whole process
 * table. Empty where `ps` has no session selection.
 */
function sessionPids(pid: number): number[] {
  try {
    const out = execFileSync("ps", ["-e", "-s", String(pid), "-o", "pid=,sid=,stat="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const rows = out.split("\n").map((line) => line.trim().split(/\s+/));
    return rows
      .filter(([, sid, stat]) => Number(sid) === pid && stat?.startsWith("Z") === false)
      .map(([member]) => Number(member));
  } catch {
    return [];
  }
}

/** SIGKILL what the child's group left behind in its session, and wait until it is gone. */
async function reapSession(pid: number): Promise<boolean> {
  const deadline = Date.now() + GROUP_REAP_WAIT_MS;
  for (;;) {
    const left = sessionPids(pid);
    if (left.length === 0) return true;
    if (Date.now() >= deadline) return false;
    for (const member of left) {
      try {
        process.kill(member, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
    await new Promise((resolve) => setTimeout(resolve, GROUP_REAP_POLL_MS));
  }
}

/**
 * Kill a child's process group and WAIT until the group is gone.
 *
 * Same decision and escalation as `killProcessTree` (SIGTERM, then SIGKILL
 * after the group grace) — but awaited, so a caller that returns only when the
 * tree is dead can rely on it. The predicate is the group, not the leader:
 * `killProcessTree` arms its SIGKILL on a timer nobody is watching, so a child
 * that reported its own exit and left a SIGTERM-ignoring descendant behind must
 * still be re-probed rather than declared dead — the `registerChild` exit hook
 * has already dropped the handle from `liveGroups` by then, while the
 * descendant burns CPU for hours behind a deleted scratch directory.
 *
 * A leader the kernel has reaped can take a beat to report the group dead.
 * Poll for up to `GROUP_REAP_SETTLE_MS`, returning as soon as the group is
 * gone; only a group still alive at that bound is signalled.
 *
 * A child that never leads a group gets `false` without being signalled: this
 * function is the group reap, and a non-group child has no tree to reap.
 *
 * Once the group is done, the rest of the child's session goes too (`reapSession`).
 *
 * `true` = the group and its session are gone. `false` = it survived SIGKILL within the wait:
 * SIGKILL is uncatchable, so a group that answers to a signal 0 that far past
 * the arm is only answerable by a membership no live process may join — the
 * zombie or stopped members a `ps -eo stat` probe shows, for which waiting
 * further would never end. A `false` warns by name, and the caller deletes its
 * scratch dir anyway: a directory is never the reason a group outlived its
 * child.
 */
export async function reapProcessGroup(child: ChildProcess): Promise<boolean> {
  if (!isGroupChild(child)) return false;
  const pid = child.pid;
  // No pid means no group was ever made, and `signalChild` cannot reach a group
  // it cannot name — the leader-handle arm alone would be theatre here.
  if (pid === undefined) return false;
  // Poll rather than sleeping for the whole settle window: a clean group can
  // disappear immediately, and a live group gets the same bounded opportunity
  // to finish its own teardown before we take over.
  const settleDeadline = Date.now() + GROUP_REAP_SETTLE_MS;
  let alive = groupAlive(pid);
  while (alive) {
    const remaining = settleDeadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(GROUP_REAP_POLL_MS, remaining)));
    alive = groupAlive(pid);
  }
  if (alive) {
    killProcessTree(child);
    const deadline = Date.now() + KILL_GRACE_MS + GROUP_REAP_WAIT_MS;
    while (groupAlive(pid) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, GROUP_REAP_POLL_MS));
    }
  }
  const sessionGone = await reapSession(pid);
  if (groupAlive(pid) || !sessionGone) {
    traceWarn(
      `spawn-kill: process group or session of child ${pid} survived SIGKILL — recorded and left behind; its scratch directory is deleted anyway`,
    );
    return false;
  }
  return true;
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
