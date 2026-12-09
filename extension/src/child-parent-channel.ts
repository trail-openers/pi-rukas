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
 * reaches the second signal — `child.kill()` targets the leader alone, so escalation must not be
 * the ordinary outcome.
 *
 * The two waits are the only reason the module is not a one-line `on("end")`:
 * Pi's shutdown can be slower than a grace, so SIGTERM goes out only after the
 * channel has been at EOF for the grace, and SIGKILL only when the child still
 * had not exited a grace after THAT.
 */
import type { ChildProcess } from "node:child_process";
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
  armed.add(child.stdin);
  // Two handles, one per half of the escalation. They are kept apart rather than
  // one reassigned timer because the two arms have different rules: `exit` clears a
  // SIGTERM that has not gone out yet, but never un-signals a child the SIGTERM has
  // already struck — so the second handle is what `exit` may cancel, and once the
  // first has fired the escalation is owed.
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
  // One arm, whichever half of the channel reports the loss: the grace is armed once
  // and both listeners share it, so a `close` that follows an `end` cannot double-signal.
  const onLostChannel = (): void => {
    if (gone() || term !== undefined || kill !== undefined) return;
    term = setTimeout(() => {
      term = undefined;
      if (gone()) return;
      // The child's own leader, not its group: the group is the parent's to signal
      // (`killProcessTree`), and this arm is a last resort for one process that has
      // lost the only driver that could talk to it.
      child.kill("SIGTERM");
      kill = setTimeout(() => {
        kill = undefined;
        if (gone()) return;
        child.kill("SIGKILL");
      }, graceMs);
    }, graceMs);
  };
  // The handle is one-way: once EOF has been seen the SIGTERM is owed, so `exit`
  // clears what has not fired and never un-signals a child mid-shutdown.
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
