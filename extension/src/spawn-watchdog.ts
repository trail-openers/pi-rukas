/**
 * spawn-watchdog — the per-spawn kill plumbing that lives around
 * `createCapSession`, extracted from `spawnSpecialistInner`.
 * Split out of spawn.ts (AGENTS.md §12 file-size limit; #1470).
 *
 * spawn.ts sat at exactly 500 of the 500-line hard limit, so the next piece of
 * wiring at the cap-session call site had no room and was being implemented as
 * a comment hoist instead of a real change. This module is the honest
 * headroom: the kill-flag declarations, the observed-exit listeners, the
 * 12-field `createCapSession` options object, the wall-clock backstop and the
 * AbortSignal arm all moved here as EXECUTABLE STATEMENTS, not as commentary.
 *
 * Two seams, deliberately kept apart because the ordering between them is
 * load-bearing:
 *
 *   1. `declareKillFlags` — the seven mutable kill flags, returned as
 *      getter/setter closures. The spawn body reads them AFTER
 *      `await once(child, "exit")` (the stderr attribution lines, `killCause`,
 *      `killBudgetMs`, `lastActivity`), so a snapshot at construction would
 *      silently lose every kill. `createCapSession` reads them by closure, so
 *      they must exist before step 2 runs.
 *   2. `armCapSession` — attaches the `exit` / `close` listeners and builds the
 *      cap session (spawn-caps.ts). Callers must run this BEFORE
 *      `createInterface`, because the stdout line handler references `caps` on
 *      the first stdout line: a `const caps` initialised after the attach would
 *      be in the TDZ for any early line (ReferenceError).
 *
 * What deliberately stays in spawn.ts, and why:
 *   - the inactivity poll (`createInactivityPoll`, spawn-inflight.ts). Its
 *     `onKill` is what WRITES the kill flags; keeping the writer next to the
 *     readers in the report tail is the shape `test-cancel.ts` probes offline.
 *   - the in-flight tool-call state and the silence-shape counters
 *     (`lastActivityKind` / `stdoutLines`): `test-kill-attribution.ts` pins
 *     those tokens to spawn.ts source text — the shape of the silence is
 *     attributed where the lines actually arrive.
 */

import type { ChildProcess } from "node:child_process";
import type { SteerSource } from "./dispatch-steer.ts";
import type { RunningState } from "./progress.ts";
import type { RoleName } from "./roles.ts";
import { createActivitySupervision } from "./spawn-activity.ts";
import { type CapSession, createCapSession } from "./spawn-caps.ts";
import { capKillGraceMs } from "./spawn-support.ts";

/**
 * The mutable kill flags of one spawn, exposed as accessor closures over the
 * caller's own `let` bindings so every read sees the current value.
 *
 * Each pair (`flags.timedOut()` / `flags.setTimedOut(true)`) is the exact
 * counterpart of a `let` in `spawnSpecialistInner`; both the cap session's
 * grace-window guards and the post-exit report tail go through the getter.
 */
export interface KillFlags {
  /** The wall-clock backstop fired (`opts.timeoutMs` or PI_ENSEMBLE_SPAWN_TIMEOUT_MS). */
  timedOut(): boolean;
  setTimedOut(v: boolean): void;
  /** #296 — the model-silence arm of the inactivity poll fired. */
  inactivityKilled(): boolean;
  setInactivityKilled(v: boolean): void;
  /** #951 — the in-flight-tool silence kill: a toolCall's result never
   * arrived, and the silence outlasted the tool-inactivity bound. */
  toolInactivityKilled(): boolean;
  setToolInactivityKilled(v: boolean): void;
  /** The opt-in no-progress arm of the same poll fired (ChildProgress.stall). */
  noProgressKilled(): boolean;
  setNoProgressKilled(v: boolean): void;
  /** #2644 — the poll's stall arm fired: the caller's hung-request window passed with the stream
   *  quiet and no tool in flight. */
  stalled(): boolean;
  setStalled(v: boolean): void;
  /** #951 — the budget that actually fired (set by the inactivity poll's
   * onKill callback; the active bound, since exactly one is armed per poll). */
  killedBudgetMs(): number;
  setKilledBudgetMs(v: number): void;
  /** Pi's user-cancel (Esc) signal propagated to the child. */
  aborted(): boolean;
  setAborted(v: boolean): void;
  /** #543 H1 — the child's exit has been OBSERVED (see `armCapSession`). */
  childExited(): boolean;
  setChildExited(v: boolean): void;
}

/**
 * Declare the seven kill flags every spawn reports with. Fresh per call — the
 * state is per-spawn and must not outlive the child.
 */
export function declareKillFlags(): KillFlags {
  let timedOut = false;
  let inactivityKilled = false;
  let toolInactivityKilled = false;
  let noProgressKilled = false;
  let stalled = false;
  let killedBudgetMs = 0;
  let aborted = false;
  let childExited = false;
  return {
    timedOut: () => timedOut,
    setTimedOut: (v) => {
      timedOut = v;
    },
    inactivityKilled: () => inactivityKilled,
    setInactivityKilled: (v) => {
      inactivityKilled = v;
    },
    toolInactivityKilled: () => toolInactivityKilled,
    setToolInactivityKilled: (v) => {
      toolInactivityKilled = v;
    },
    noProgressKilled: () => noProgressKilled,
    setNoProgressKilled: (v) => {
      noProgressKilled = v;
    },
    stalled: () => stalled,
    setStalled: (v) => {
      stalled = v;
    },
    killedBudgetMs: () => killedBudgetMs,
    setKilledBudgetMs: (v) => {
      killedBudgetMs = v;
    },
    aborted: () => aborted,
    setAborted: (v) => {
      aborted = v;
    },
    childExited: () => childExited,
    setChildExited: (v) => {
      childExited = v;
    },
  };
}

/**
 * Attach the observed-exit listeners and build the cap session.
 *
 * #543 H1 — grace-window kill race: `exit` / `close` set `childExited`
 * immediately, before the caller's `once(child, "exit")` await can resolve.
 * The guard relies on the `exit` event's ordering (it fires before the process
 * is reaped); `close` is belt-and-braces — it fires only after `exit`, once
 * stdio is fully drained. Both listeners are attached HERE, before
 * `createCapSession` runs, so a grace poll can never observe a dead child with
 * the flag still false.
 *
 * #543 F1/F6 — the cap session (spawn-caps.ts) owns the per-spawn
 * detector/tracker state, the grace-window timers and the killCause priority
 * (loop > inactivity = tool-inactivity > token-budget > timeout > abort — the
 * most specific wins). `capKillGraceMs()` is read exactly ONCE here and handed
 * to the session, which passes it to both caps — a per-poll re-read would let
 * a mid-spawn env mutation desync the token-budget grace window.
 */
export function armCapSession(
  child: ChildProcess,
  flags: KillFlags,
  session: {
    role: RoleName;
    /** Steering seam (F2); undefined for callers without a job. */
    onSteer?: (message: string, source: SteerSource) => void;
    runningState: RunningState;
    /** #1827 — see `CapSessionOpts.boundArmed`. */
    boundArmed?: () => boolean;
    /** #1991 — set when the spawn armed a budget-progress steer, which is the
     * signal that stands the #546 turn nudge down (the cap session reads it
     * inside `turnNudge`). A getter, not a boolean: the pacing stack is armed
     * AFTER `armCapSession`, whose ordering before the stdout pump is
     * load-bearing, so the caps read it by closure like every other flag here. */
    budgetProgressActive?: () => boolean;
    /** Caller-supplied per-child tool-call ceiling and its turn grace. */
    toolCallCap?: number;
    toolCallCapGraceTurns?: number;
    /** The spawn's one-way killing-bound flag and final-report signal. */
    armBound?: () => void;
    reported?: () => boolean;
  },
): CapSession {
  child.on("exit", () => {
    flags.setChildExited(true);
  });
  child.on("close", () => {
    flags.setChildExited(true);
  });
  const activity = createActivitySupervision({
    child,
    role: session.role,
    stdin: child.stdin ?? ({ write: () => true } as unknown as import("node:stream").Writable),
    state: () => ({
      turns: session.runningState.turns,
      toolCalls: Math.max(session.runningState.toolUses, session.runningState.usage.toolCalls ?? 0),
    }),
    ...(session.toolCallCap === undefined ? {} : { cap: session.toolCallCap }),
    ...(session.toolCallCapGraceTurns === undefined
      ? {}
      : { graceTurns: session.toolCallCapGraceTurns }),
    ...(session.onSteer ? { onSteer: session.onSteer } : {}),
    armBound: session.armBound ?? (() => undefined),
    ...(session.boundArmed ? { boundArmed: session.boundArmed } : {}),
    exited: () => flags.childExited() || child.exitCode != null || child.signalCode != null,
    reported: session.reported ?? (() => false),
  });
  const caps = createCapSession({
    role: session.role,
    child,
    onSteer: session.onSteer,
    totalTokens: () => session.runningState.totalTokens,
    timedOut: flags.timedOut,
    inactivityKilled: flags.inactivityKilled,
    toolInactivityKilled: flags.toolInactivityKilled,
    noProgressKilled: flags.noProgressKilled,
    stalled: flags.stalled,
    aborted: flags.aborted,
    capKillGraceMs: capKillGraceMs(),
    childExited: flags.childExited,
    turns: () => session.runningState.turns,
    boundArmed: session.boundArmed,
    budgetProgressActive: () => session.budgetProgressActive?.() === true,
  });
  caps.activity = activity;
  caps.observeEvent = activity.observeEvent;
  const cleanup = caps.cleanup;
  caps.cleanup = () => {
    activity.stop();
    cleanup();
  };
  return caps;
}

/**
 * #1827 — the five kill-cause stderr lines, moved verbatim out of `spawn.ts`
 * for the §12 size cap. They belong beside the flags they report: each line
 * names the budget that the flag's setter recorded, and the comment-retention
 * gate #948 keeps the wording identical. `appendStderr` is the spawn's ring
 * buffer, so the operator sees them in the result's stderr exactly as before.
 */
export function traceKillCauses(
  flags: KillFlags,
  timeoutMs: number,
  appendStderr: (s: string) => void,
): void {
  if (flags.timedOut()) {
    appendStderr(`\n[pi-rukas] killed after ${timeoutMs}ms timeout`);
  }
  if (flags.inactivityKilled()) {
    appendStderr(`\n[pi-rukas] killed after ${flags.killedBudgetMs()}ms inactivity`);
  }
  if (flags.toolInactivityKilled()) {
    appendStderr(
      `\n[pi-rukas] killed after ${flags.killedBudgetMs()}ms with a tool call in flight (tool-inactivity)`,
    );
  }
  if (flags.noProgressKilled()) {
    appendStderr(
      `\n[pi-rukas] killed after ${flags.killedBudgetMs()}ms without progress (no-progress)`,
    );
  }
  if (flags.aborted()) {
    appendStderr("\n[pi-rukas] cancelled by user (Esc)");
  }
}
