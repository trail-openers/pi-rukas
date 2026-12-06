/**
 * A driven scheduler and driven clock for the REAL heartbeat wiring.
 *
 * `test-verify-heartbeat-repeat.ts` owns the facts only production
 * `armVerifyHeartbeat` can answer: it REPEATS, each beat carries its own `at`,
 * nothing lands after `stop()`, and the timer it armed is the one production
 * unref'd. The only way to see them is to arm the real wiring rather than the
 * pump with injected deps — but the real wiring reaches for `setInterval` and
 * `Date.now`, and a case that SLEEPS on them asserts a beat-count floor against
 * however many ticks a loaded runner squeezed into the window. A correct run
 * then reads as a dead pump: the CI red was `no beat starts after stop()`
 * reading 9 then 10, and the own-index row under load.
 *
 * So the timer and the clock are handed to the wiring and driven by hand:
 *
 *   - `setInterval` captures the callback the pump registers and hands back a
 *     plain object that only RECORDS what production does to it — `unrefed` is
 *     set solely by the wiring's own `t?.unref?.()` line, never by this harness;
 *   - `Date.now` is driven for the arm's whole life, because the pump stamps its
 *     beat inside an async persist: a clock restored the moment the wiring
 *     returned would have the real wall clock stamp it, and no assertion could
 *     name the value it expects. Every tick is a distinct `startAt + n * tickMs`,
 *     so a beat's `at` and `elapsedSeconds` are exact numbers the case chose;
 *   - `fire()` calls the registered callback exactly as many times as the case
 *     says, and `stopAndFire()` calls it AGAIN after `stop()` ran — the only way
 *     to see whether `stop()` stopped anything, since a pump that lost its
 *     `beating` flag still beats on a scheduler nobody fires.
 *
 * This harness observes and never implements. The wiring keeps its own `persist`
 * (the real `appendBeat`) and its own `setInterval` mapping; the harness replaces
 * neither, so the lines that put a beat on disk are the lines under test. Beats
 * are counted by reading the real state file back with `readState`.
 *
 * The wait for a beat is `drainStateWrites` — the state file's own per-file write
 * queue — and never a sleep. The pump invokes its callback with `void
 * beat().catch(…)`, so nothing on the pump side says when a beat landed, and
 * polling the file cannot answer either: a write queued a moment ago is not yet
 * ATTACHED to the chain, so an idle file is indistinguishable from a beat about to
 * arrive. Only the queue that orders the write can say it has landed.
 */

import type { WorkEvent } from "../../src/workflow-state-events.ts";
import { type WorkState, drainStateWrites, readState } from "../../src/workflow-state.ts";

/** A `verify-heartbeat` read back off the state file. */
export type Beat = WorkEvent & { kind: "verify-heartbeat" };

/** One timer the wiring armed, and what production did to it. */
export type DrivenTimer = {
  /** Set ONLY by production's `t?.unref?.()`. The harness never sets it. */
  unrefed: boolean;
  /** Set when the wiring's cancel ran on this arm. */
  cleared: boolean;
};

/** The state of one driven arm: what the wiring registered, and how to drive it. */
export type DrivenArm = {
  /** Repeating timers the wiring armed (0 = the off switch, 1 = a normal arm). */
  arms: () => number;
  /** The interval handed to `setInterval`, per armed timer. */
  armedAt: () => number[];
  /** The timer objects the wiring received, in arm order. */
  timers: () => DrivenTimer[];
  /** Callbacks registered on the injected `setInterval`, in registration order. */
  callbacks: () => Array<() => void>;
  /** The value the driven clock holds for the current tick. */
  clockAt: () => number;
  /** The value the nth tick's beat must carry. */
  tickAt: (n: number) => number;
  /** Ticks fired so far. */
  ticks: () => number;
  /** Fire every registered callback once. Resolves once their beats have written. */
  fire: () => Promise<void>;
  /**
   * Fire `n` callbacks and leave their beats UNDRAINED, so a case can interleave a
   * driver write between the beat and its landing. Await the returned promise only
   * once that race has been set up; `settle()` (or any later `fire`) drains it.
   */
  fireOnly: (n?: number) => Promise<void>;
  /** Run the wiring's `stop()`. Idempotent; awaiting it is harmless. */
  stop: () => Promise<void>;
  /** `stop()`, then fire `n` callbacks after it. Resolves when anything they wrote lands. */
  stopAndFire: (n?: number) => Promise<void>;
  /** Await the state file's write queue: every queued write, in the order it queued them. */
  settle: () => Promise<void>;
  /** The beats on disk, in file order, after draining. */
  beats: () => Promise<Beat[]>;
  /** The whole event log on disk, in file order, after draining. */
  log: () => Promise<WorkEvent[]>;
  /** Restore `setInterval` / `Date.now`. Idempotent; the caller owns `restore()` and the test file calls it in its `finally`. */
  restore: () => void;
};

/** The `verify-heartbeat` entries of a log, in file order. */
export function beatsOfLog(log: readonly WorkEvent[]): Beat[] {
  return log.filter((e): e is Beat => e.kind === "verify-heartbeat");
}

/** The beats of one read state, for the cases that read the file themselves. */
export function beatsOfState(state: WorkState | undefined): Beat[] {
  return beatsOfLog(state?.eventLog ?? []);
}

/** One yield of the microtask queue — the drain's "let the next write attach" turn. */
const microtask = () => Promise.resolve();

/**
 * Drive one arm of the real heartbeat wiring.
 *
 * `arm()` is called INSIDE the replacement globals, so the wiring registers on THIS
 * scheduler and cannot reach a real timer. The globals stay up for the arm's whole
 * life (see the module header for why the clock must outlive the arm call);
 * the caller owns {@link DrivenArm.restore} and the test file calls it in its
 * `finally` — nothing in this harness restores them on its own.
 *
 * `intervalMs: 0` is the off switch and must arm nothing; the scheduler does not
 * specialise it, so `arms() === 0` there is the wiring's own answer.
 */
export function driveHeartbeat(opts: {
  /** Run the real wiring under the replacement globals; returns its `stop()`. */
  arm: () => () => void;
  /** The cycle whose state file the beats land in (the missing-file case has one too). */
  repoRoot: string;
  issue: number;
  /** The value the driven clock answers before the first tick. */
  startAt: number;
  /** The ms each tick advances the clock — a whole second, so `elapsedSeconds` steps. */
  tickMs?: number;
}): DrivenArm {
  const tickMs = opts.tickMs ?? 1_000;
  const startAt = opts.startAt;
  const savedSetInterval = globalThis.setInterval;
  const savedNow = Date.now;

  const timers: DrivenTimer[] = [];
  const intervals: number[] = [];
  const callbacks: Array<() => void> = [];
  let ticks = 0;
  let stopped = false;

  // The clock is driven, not slept on, and one value is handed out per tick: the
  // pump reads `now()` for the beat's `at` and `appendBeat` reads it again for an
  // interrupt stamp, so one beat must not be stamped with two different times.
  // `ticks` only ever increases, so two beats can never share an `at`.
  const clockAt = () => startAt + ticks * tickMs;
  const tickAt = (n: number) => startAt + n * tickMs;

  (globalThis as { setInterval?: unknown }).setInterval = ((fn: () => void, ms: number) => {
    intervals.push(ms);
    const timer: DrivenTimer = { unrefed: false, cleared: false };
    timers.push(timer);
    callbacks.push(fn);
    // Not a timer: nothing the harness hands back may hold the process, and the
    // cancel the wiring calls on it has something inert to clear.
    const fake = {
      unref: () => {
        timer.unrefed = true;
        return fake;
      },
      ref: () => fake,
      hasRef: () => false,
    };
    return fake as unknown as ReturnType<typeof setInterval>;
  }) as typeof setInterval;
  Date.now = clockAt;

  const restore = () => {
    (globalThis as { setInterval?: unknown }).setInterval = savedSetInterval;
    Date.now = savedNow;
  };

  let stop: () => void;
  try {
    stop = opts.arm();
  } catch (err) {
    restore();
    throw err;
  }

  const cancel = () => {
    if (stopped) return;
    stopped = true;
    stop();
    for (const t of timers) t.cleared = true;
  };

  const settle = () => drainStateWrites(opts.repoRoot, opts.issue, microtask);

  const fireOne = async (index: number, drain: boolean) => {
    const fn = callbacks.length === 0 ? undefined : callbacks[index % callbacks.length];
    if (fn === undefined) return;
    // One tick per fire, taken BEFORE the callback runs so the beat it builds reads
    // the value this tick owns.
    ticks++;
    // `settle` is the file's own write queue — the pump's callback returns
    // synchronously and swallows its beat, so nothing on the pump side says when the
    // write landed. `fireOnly` skips the drain on purpose, so a case can interleave a
    // driver write while the beat is still in flight.
    await fn();
    if (drain) await settle();
  };

  const fireMany = async (n?: number, drain = true) => {
    for (let i = 0; i < (n ?? 1); i++) await fireOne(i, drain);
  };

  const readLog = async (): Promise<WorkEvent[]> =>
    ((await readState(opts.repoRoot, opts.issue)) as WorkState | undefined)?.eventLog ?? [];

  return {
    arms: () => intervals.length,
    armedAt: () => intervals.slice(),
    timers: () => timers,
    callbacks: () => callbacks,
    clockAt,
    tickAt,
    ticks: () => ticks,
    fire: () => fireMany(Math.max(1, callbacks.length)),
    fireOnly: (n?: number) => fireMany(n, false),
    stop: async () => cancel(),
    stopAndFire: async (n = 1) => {
      // stop() FIRST, then a callback: the row this exists for is a pump that keeps
      // beating after the gate closed, and nothing else ever fires once `stop()` has
      // run — the timer object is inert and no real scheduler fires a cancelled one.
      cancel();
      await fireMany(n);
    },
    settle,
    beats: async () => beatsOfLog(await settle().then(readLog)),
    log: async () => {
      await settle();
      return readLog();
    },
    restore,
  };
}
