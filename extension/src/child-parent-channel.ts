/**
 * child-parent-channel — a child whose driver is gone stops working.
 *
 * A specialist child is spawned `detached: true` when its parent has no terminal
 * (`leadsProcessGroup`), so a kill that never reaches the group leaves the child
 * alive, holding a worktree, still writing to it. That is what happened to a lean
 * run whose kill signal was aimed at the lock owner's pid rather than at the
 * child: the child outlived the run that owned it and committed twice more
 * against a spec the run had since amended.
 *
 * The child has one channel to its driver — the RPC pipe on its stdin. When the parent closes its
 * half of that pipe (its own exit, its teardown `finally`, or a kill that reaped the parent but not
 * this child) the pipe is finished and nothing will ever be read by the child or answered back to
 * it. The RPC loop has no reason to stay alive then, and every second it stays alive is a second a
 * detached child can edit a tree its driver has forgotten. Node calls the read half's EOF `end` and
 * the write half's `close`, and either is the loss — a `close` on our own `end()` is the courteous
 * close every normal dispatch does on `agent_end`, which is why the escalation below waits a grace
 * before it signals anything: a child that shuts itself down in that window is never touched.
 *
 * So EOF is a shutdown order, on a BOUND: one grace after the channel is lost, then SIGTERM, then
 * SIGKILL after another. The bound has to exist because Pi's own stdin handler runs a `void
 * shutdown()` whose listener returns without yielding (`exit-cause.ts`): with our listener queued
 * behind that one, an in-flight request that wedges can leave the loop running after EOF, and an
 * unbound wait is the same hang this module exists to end. A child that honoured SIGTERM never
 * reaches the second signal — a lone `child.kill()` targets the leader alone, so escalation must not
 * be the ordinary outcome. Both signals go through `signalChildTree` (spawn-kill.ts), so a child
 * that leads its own group loses its grandchildren with it: a detached child whose group kept
 * writing into a worktree is the incident this module exists to end.
 *
 * The two waits are the only reason the module is not a one-line `on("end")`:
 * Pi's shutdown can be slower than a grace, so SIGTERM goes out only after the
 * channel has been at EOF for the grace, and SIGKILL only when the child still
 * had not exited a grace after THAT.
 *
 * Two things scope the arm, both from the same worry — that this last resort
 * should never be what ends a healthy dispatch:
 *
 *  - it arms only for a child that LEADS its own process group (`leadsGroup`).
 *    A signal from here is worth paying for only when the parent could not
 *    otherwise reach the child's tree, and that is exactly the group shape. A
 *    child sharing the terminal's foreground group is reachable by the ordinary
 *    kill paths and by Ctrl-C, and arming a second killer for it puts a live
 *    child at risk for a pipe event that says nothing about its driver.
 *  - `noteParentClose(child)` (spawn-stdin-close.ts) marks a PARENT-ordered
 *    close of our own writable half (spawn's `endStdin`, which every normal
 *    dispatch runs on `agent_end`). A channel event that arrives while that
 *    mark is fresh is a courtesy and not a lost driver, and the arm does not
 *    signal for one.
 */
import type { ChildProcess } from "node:child_process";
import { signalChildTree } from "./spawn-kill.ts";
import { closeExcuses, closeMarkUntil } from "./spawn-stdin-close.ts";
import { childHasExited } from "./spawn-support.ts";

/**
 * How long EOF goes unanswered before it counts as a lost driver, and how long
 * a signalled child gets before the stronger signal.
 *
 * Tens of seconds, because both waits sit around work the child is allowed to
 * finish: the shutdown Pi runs on its own EOF listener gets one grace to land,
 * and an agent turn still in flight gets the other to be cut short. Shorter and
 * a well-behaved child is SIGKILLed for being busy; longer and a detached child
 * keeps working a minute past the driver that owned it.
 */
export const PARENT_CHANNEL_GRACE_MS = 20_000;

/**
 * Arm the closed-parent-channel exit for one child.
 *
 * Call it after the child's stdio exists and while the parent still owns the
 * child: the listener is on the child's stdin, and a closed channel is a
 * statement about that pipe, not about the parent's lifetime.
 *
 * Idempotent per child, and every timer is cleared the moment the child exits.
 * A child that exits while the parent is still reading gets nothing: a normal
 * dispatch ends this way and the spawn's own exit await is what reports it.
 */
export function armParentChannelExit(
  child: ChildProcess,
  graceMs: number = PARENT_CHANNEL_GRACE_MS,
): void {
  if (child.stdin === null || armed.has(child.stdin)) return;
  // The grace is a BOUND, and `setTimeout` treats 0, NaN, a negative and an
  // overflowing value as "fire on the next tick" — the opposite of a bound, and
  // the shape that SIGKILLs a live child the instant its pipe closes. A caller
  // that passes a computed grace (a config read, an arithmetic slip) gets the
  // shipped default for anything that is not a positive finite number.
  const grace = Number.isFinite(graceMs) && graceMs > 0 ? graceMs : PARENT_CHANNEL_GRACE_MS;
  armed.add(child.stdin);
  // The arm is per stdin and the courtesy mark is per child; `closeExcuses`
  // reads the mark off the child this listener belongs to.
  // Two handles, one per half of the escalation. They are kept apart rather than
  // one reassigned timer because the two arms have different rules: `exit` clears
  // the pending pre-SIGTERM wait or courtesy re-arm, but never un-signals a child
  // the SIGTERM has already struck — so the second handle is what `exit` may cancel,
  // and once the first has fired the escalation is owed.
  let term: ReturnType<typeof setTimeout> | undefined;
  let kill: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    if (term !== undefined) clearTimeout(term);
    if (kill !== undefined) clearTimeout(kill);
  };
  // A child Node has already reaped is gone whatever the event queue still owes
  // this spawn; `childHasExited` is the project's one predicate for that, and it
  // is what keeps a `close` that arrives after the exit from signalling a corpse.
  const gone = () => childHasExited(undefined, child);
  // Re-check at the courtesy mark's own expiry. `term` is the one timer for
  // either this check or the normal pre-SIGTERM wait, so the two channel
  // listeners cannot schedule competing arms. A timer can fire in the same
  // millisecond as the expiry; the one-millisecond retry avoids treating that
  // boundary as a fresh courtesy forever.
  const deferForCourtesy = (retry = false): boolean => {
    const until = closeMarkUntil(child);
    if (until === undefined || !closeExcuses(child, Date.now())) return false;
    if (term !== undefined) clearTimeout(term);
    term = setTimeout(check, Math.max(retry ? 1 : 0, until - Date.now()));
    return true;
  };
  const check = (): void => {
    term = undefined;
    if (gone()) return;
    if (deferForCourtesy(true)) return;
    onLostChannel();
  };
  // One arm, whichever half of the channel reports the loss: the grace is armed once
  // and both listeners share it, so a `close` that follows an `end` cannot double-signal.
  const onLostChannel = (): void => {
    if (gone() || kill !== undefined) return;
    if (deferForCourtesy()) return;
    if (term !== undefined) return;
    term = setTimeout(() => {
      term = undefined;
      if (gone() || deferForCourtesy()) return;
      signalChildTree(child, "SIGTERM");
      kill = setTimeout(() => {
        kill = undefined;
        if (gone()) return;
        signalChildTree(child, "SIGKILL");
      }, grace);
    }, grace);
  };
  // The handle is one-way: once channel loss is armed, `exit` clears what has not
  // fired and never un-signals a child mid-shutdown.
  child.once("exit", stop);
  // The channel has two ends and only one of them is written to. Closing OUR half
  // (`end()`, which every normal dispatch does on `agent_end`) emits `finish` and
  // `close` here and never `end`: EOF is the OTHER direction — the writer's EOF that
  // a driver's exit or a kill of the parent leaves on the pipe. Listening to `end`
  // alone is a hook that never fires on the path it exists for, and fires on the one
  // path (a courteous close) where the child has work still owed to it.
  child.stdin.once("end", onLostChannel);
  child.stdin.once("close", onLostChannel);
}

/** The stdin handles already armed, so a second call for one child is a no-op. */
const armed = new WeakSet<NodeJS.WritableStream>();
