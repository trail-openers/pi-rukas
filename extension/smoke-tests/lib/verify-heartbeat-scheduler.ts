/**
 * A driven scheduler and driven clock for the REAL heartbeat wiring.
 *
 * `test-verify-heartbeat-repeat.ts` owns the facts only production `armVerifyHeartbeat`
 * can answer: it REPEATS, each beat carries its own `at`, nothing lands after
 * `stop()`, and the timer it armed is the one production unref'd. The only way to see
 * them is to arm the real wiring rather than the pump with injected deps — but the
 * real wiring reaches for `setInterval` and `Date.now`, and a case that SLEEPS on them
 * asserts a beat-count floor against however many ticks a loaded runner squeezed into
 * the window. A correct run then reads as a dead pump: the CI red was
 * `no beat starts after stop()` reading 9 then 10, and the own-index row under load.
 *
 * So the timer and the clock are handed to the wiring and driven by hand:
 *
 *   - `setInterval` captures the callback the pump registers and hands back a plain
 *     object that only RECORDS what production does to it — `unrefed` is set solely by
 *     the wiring's own `t?.unref?.()` line, never by this harness;
 *   - `Date.now` is driven for the WHOLE lifetime of the arm, not just the arm call:
 *     the pump stamps its beat inside an async persist, so a clock restored the
 *     moment the wiring returned would have the beat stamped by the real wall clock
 *     and no assertion could name the value it expects. Every tick is a distinct
 *     value (`startAt + n * tickMs`), so `at` and `elapsedSeconds` are exact;
 *   - `fire()` calls the registered callback exactly as many times as the case says,
 *     and `stopAndFire()` calls it AGAIN after `stop()` ran — the only way to see
 *     whether `stop()` stopped anything, since a pump that forgot its `beating` flag
 *     still beats on a scheduler nobody fires.
 *
 * What stays real is the thing under test: the wiring registers its own callback,
 * builds each beat on the driven clock, and persists through the real `appendBeat` to
 * a real state file. The harness supplies no callback, no event and no beat count —
 * a registration that never happened, a beat written at a fixed index, or an armed
 * timer production never unref'd all read as failures at the call site.
 *
 * `fire()` returns the pump's own beat promise rather than awaiting it and reading the
 * file afterwards: `appendBeat` writes inside the state file's per-file write chain
 * (`workflow-state.ts`'s `enqueue`), and a read started while that chain still holds a
 * beat is ordered *behind* it — so a helper that drained and then read could answer
 * from bytes written before the drain even began. A case awaits the promise, then
 * reads, and the count it gets is the number of ticks it fired.
 */

import { readFile } from "node:fs/promises";
import * as workflowState from "../../src/workflow-state.ts";
import type { WorkState } from "../../src/workflow-state.ts";
import type { WorkEvent } from "../../src/workflow-state-events.ts";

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
  /** The value the nth tick's beat must carry (`startAt + n * tickMs`). */
  tickAt: (n: number) => number;
  /** Ticks fired so far. */
  ticks: () => number;
  /** Advance the driven clock by one tick without firing a callback. */
  tick: () => void;
  /** Fire every registered callback once. Resolves when their beats have written. */
  fire: () => Promise<void>;
  /** Fire `n` callbacks without stopping (a case that keeps the arm live). */
  fireOnly: (n?: number) => Promise<void>;
  /** Run the wiring's `stop()`. */
  stop: () => void;
  /** `stop()`, then fire `n` callbacks after it. Resolves when anything they wrote lands. */
  stopAndFire: (n?: number) => Promise<void>;
  /** Drain every beat this arm has started. */
  settle: () => Promise<void>;
  /** The beats on disk, in file order, after draining. */
  beats: () => Promise<Beat[]>;
  /** The whole event log on disk, in file order, after draining. */
  log: () => Promise<WorkEvent[]>;
  /** Restore `setInterval` / `Date.now`. Idempotent; the driver's `finally` calls it too. */
  restore: () => void;
};

/** The whole event log, or `undefined` for a cycle that persisted nothing. */
async function readLog(file: string): Promise<WorkEvent[] | undefined> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch {
    return undefined;
  }
  return ((JSON.parse(raw) as WorkState).eventLog ?? []) as WorkEvent[];
}

/** The `verify-heartbeat` entries of a log, in file order. */
export function beatsOfLog(log: readonly WorkEvent[]): Beat[] {
  return log.filter((e): e is Beat => e.kind === "verify-heartbeat");
}

/**
 * Drive one arm of the real heartbeat wiring.
 *
 * The replacement globals stay up for the arm's whole life — arming, every tick, and
 * every beat write — because the wiring reads the clock inside its persist. Callers run
 * their own driver writes (`persistCycle`) under the same driven clock, which is what
 * production does; `restore()` (or the driver's `finally`) puts the process globals
 * back.
 *
 * `intervalMs: 0` is the off switch and must arm nothing; the scheduler does not
 * specialise it, so `arms() === 0` there is the wiring's own answer.
 */
export function driveHeartbeat(opts: {
  /** Run the real wiring under the replacement globals; returns its `stop()`. */
  arm: () => () => void;
  /** The state file the beats land in (the missing-file case passes none). */
  file?: string;
  /** The value the driven clock answers before the first tick. */
  startAt: number;
  /** The ms each tick advances the clock — a whole second, so `elapsedSeconds` steps. */
  tickMs?: number;
  /**
   * Look up the write in flight for one state file. Supplied by the caller so this
   * harness reaches the state module's own chain without the module reaching back.
   */
  writeChain: (file: string) => Promise<void> | undefined;
}): DrivenArm {
  const tickMs = opts.tickMs ?? 1_000;
  const startAt = opts.startAt;
  const savedSetInterval = globalThis.setInterval;
  const savedNow = Date.now;

  const timers: DrivenTimer[] = [];
  const intervals: number[] = [];
  const callbacks: Array<() => void> = [];
  /**
   * The file's write chain, taken from the state module at arm time rather than
   * declared here. `workflow-state.ts`'s per-file `enqueue` slot is what orders a beat
   * against every other write, so the honest "has my beat landed?" question is
   * answered by that chain and nothing else. `get` returns the promise in flight, or
   * `undefined` when the file is idle.
   */
  const writeChain: (file: string) => Promise<void> | undefined =
    opts.writeChain ??
    ((file) =>
      (workflowState as unknown as { __writeChain?: (f: string) => Promise<void> | undefined })
        .__writeChain?.(file));
  let ticks = 0;
  let stopped = false;

  // The clock is driven, not slept on, and one value is handed out per tick: the
  // pump reads `now()` for the beat's `at` and `appendBeat` may read it again for an
  // interrupt stamp, and one beat must not be stamped twice with two different times.
  // `ticks` only ever increases, so two beats can never share an `at`.
  const clockAt = () => startAt + ticks * tickMs;
  const tickAt = (n: number) => startAt + n * tickMs;

  (globalThis as { setInterval?: unknown }).setInterval = ((fn: () => void, ms: number) => {
    intervals.push(ms);
    const timer: DrivenTimer = { unrefed: false, cleared: false };
    timers.push(timer);
    // The pump calls the registered callback with `void beat().catch(…)`, so what it
    // returns is always `undefined` — the scheduler keeps the callback itself and
    // drains the beat through the file's write chain (see `settle`).
    callbacks.push(fn);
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

  const fireOne = async (index: number) => {
    const fn = callbacks.length === 0 ? undefined : callbacks[index % callbacks.length];
    if (fn === undefined) return;
    // One tick per fire, taken BEFORE the callback runs so the beat it builds reads
    // the value this tick owns.
    ticks++;
    await fn();
    await settle();
  };

  const fireMany = async (n?: number) => {
    for (let i = 0; i < (n ?? 1); i++) await fireOne(i);
  };

  const settle = async () => {
    // The drain is the STATE FILE's own write chain, not the pump's promise.
    //
    // `startVerifyHeartbeat` calls its registered callback with `void beat().catch(…)`
    // — the pump owns the beat's failure and deliberately gives the caller nothing to
    // await — so the scheduler has no handle on a beat's write, and the file's own
    // serialisation is the only thing that can say whether it landed.
    //
    // The `setImmediate` BEFORE the first look is load-bearing, not padding:
    // `enqueue` schedules its task with `prev.then(task)`, so a beat queued moments
    // ago is not yet ATTACHED to the chain, and a chain read taken then answers
    // "nothing in flight" — which is exactly how a live pump gets misread as a dead
    // one. Yielding a macrotask lets the queued task attach; the loop re-checks so a
    // beat queued while we waited is caught too.
    for (let guard = 0; guard < 100; guard++) {
      await new Promise<void>((r) => setImmediate(r));
      const chain = opts.file === undefined ? undefined : writeChain(opts.file);
      if (chain === undefined) return;
      await chain;
    }
  };

  return {
    arms: () => intervals.length,
    armedAt: () => intervals.slice(),
    timers: () => timers,
    callbacks: () => callbacks,
    clockAt,
    tickAt,
    ticks: () => ticks,
    tick: () => {
      ticks++;
    },
    fire: () => fireMany(Math.max(1, callbacks.length)),
    fireOnly: fireMany,
    stop: () => {
      if (stopped) return;
      stopped = true;
      stop();
      for (const t of timers) t.cleared = true;
    },
    stopAndFire: async (n = 1) => {
      // stop() first, THEN a callback: the row this exists for is a pump that keeps
      // beating after the gate closed, and nothing else ever fires once `stop()` has
      // run — the real timer is gone and no scheduler fires a cancelled one by hand.
      stop();
      for (const t of timers) t.cleared = true;
      stopped = true;
      await fireMany(n);
    },
    settle,
    beats: async () => beatsOfLog(await settle().then(() => readLog(opts.file ?? "")) ?? []),
    log: async () => (await settle(), (await readLog(opts.file ?? "")) ?? []),
    restore,
  };
}
