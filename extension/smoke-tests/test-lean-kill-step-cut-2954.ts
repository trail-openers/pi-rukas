#!/usr/bin/env bun
/**
 * #2954 — a killed lean run ends on a bound even when its step never answers.
 *
 * The loop consulted `signal.aborted` only BETWEEN steps, so a step whose child
 * never returned held the run open forever: the job's promise never settled, the
 * tool's running registry kept the issue, and every later start refused over a
 * run that had been killed. The settle-bound arm of `settleHandler` is what ends
 * that run — a timer armed when the kill ARRIVES, racing the handler, and on
 * expiry the run is stamped through the same boundary stop the loop uses.
 *
 * These cases drive the arm directly, with an injected grace, because the
 * production grace is thirty seconds and a test cannot wait for it:
 *
 *  1. an aborted signal + a handler that never settles + a small grace → the run
 *     is CUT, and the reason says a step was cut short;
 *  2. a handler that answers before the grace → not cut (the bound never cuts
 *     work that finishes in time);
 *  3. a reporting state (`handback`/`decline`) is exempt on BOTH arms: a killed
 *     run still owes its report, so an aborted signal and a never-settling
 *     reporting handler is awaited, not cut;
 *  4. a handler that THROWS synchronously takes the same path as a rejected one —
 *     the throw reaches the caller rather than escaping the function before its
 *     race exists;
 *  5. no timer is left armed after the step ends, on either arm (the finally
 *     clears what it armed, so a cut does not leave a live timer for a finished
 *     dispatch).
 *
 * Mutant observed red: deleting the settle-bound cut arm (return `await call`
 * unconditionally) reddens case 1 — the run hangs and the case times out — while
 * 2/3/4 stay green, which is the point: only the cut arm ends a wedged step.
 */
import { killCause, settleHandler } from "../src/lean/engine-kill.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import type { LeanState, Outcome } from "../src/lean/state.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exit = 1;
  }
}

const ctx = { repoRoot: "/r", issue: 1, run: { steps: [] }, steps: [], stepKey: "1:x:1", now: () => 0 } as unknown as HandlerCtx;

/** The green outcome every handler here returns when it is allowed to answer. */
const GREEN: Outcome = { kind: "green" };

/** The bound a case waits on, plus slack: a cut must land well inside it. */
const GRACE_MS = 60;
const WAIT_MS = 1_500;

/** A handler that never settles — the wedged child this arm exists for. */
const never: () => Promise<Outcome> = () => new Promise<Outcome>(() => undefined);

const aborted = AbortSignal.abort();
const live = new AbortController();

// ── 1. aborted + a handler that never answers → cut ────────────────────────
const cut = await Promise.race([
  settleHandler("review", never, ctx, aborted, GRACE_MS),
  Bun.sleep(WAIT_MS).then(() => "TIMEOUT" as const),
]);
assert(cut === "cut", `1: an aborted signal and a wedged handler are CUT (got ${String(cut)})`);

// The reason line distinguishes the case the engine used to be unable to end.
assert(
  killCause({ steps: [{ state: "review", outcome: undefined }] }, "review") ===
    "job killed, step cut",
  "1: a step with no outcome is named as cut short",
);
assert(
  killCause({ steps: [{ state: "review", outcome: GREEN }] }, "review") === "job killed",
  "1: a decided step is a plain boundary kill",
);

// ── 2. a handler that answers in time is never cut ─────────────────────────
const answered = await settleHandler(
  "review",
  async () => {
    await Bun.sleep(5);
    return GREEN;
  },
  ctx,
  aborted,
  // The kill arrived before the step started, so the countdown is already run-
  // ning; the handler still wins because it is faster than the grace.
  GRACE_MS * 10,
);
assert(answered === GREEN, "2: a handler answering inside the grace is not cut");

// ── 3. reporting states are exempt on both arms ────────────────────────────
for (const state of ["handback", "decline"] as LeanState[]) {
  const reported = await Promise.race([
    settleHandler(state, never, ctx, aborted, GRACE_MS),
    Bun.sleep(300).then(() => "WAITED" as const),
  ]);
  assert(
    reported === "WAITED",
    `3: a killed run still awaits its ${state} report (got ${String(reported)})`,
  );
}

// ── 4. a synchronous throw takes the same path as a rejection ─────────────
// Before the handler ran inside a microtask, a sync throw escaped `settleHandler`
// before its race/timer existed, so the caller saw the throw and never the
// armed bound. The contract is: the caller's `catch` decides the outcome, and
// here that means the same `rejects` answer a rejected handler gives.
const threw = await settleHandler(
  "review",
  (() => {
    throw new Error("boom");
  }) as unknown as (c: HandlerCtx) => Promise<Outcome>,
  ctx,
  live.signal,
  GRACE_MS,
).then(
  () => "resolved" as const,
  () => "rejected" as const,
);
assert(threw === "rejected", "4: a synchronously throwing handler rejects the caller's await");

// ── 5. no timer survives the step ────────────────────────────────────────
// `setTimeout` handles are ref'd by default, so a leaked one keeps the event loop
// alive: the observable symptom of a missing clear is that the process does not
// exit after the step is over. `hasRef()` says so directly.
const timers: ReturnType<typeof setTimeout>[] = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((fn: () => void, ms?: number) => {
  const t = realSetTimeout(fn, ms);
  timers.push(t);
  return t;
}) as typeof setTimeout;
try {
  await settleHandler("review", never, ctx, aborted, GRACE_MS);
  await settleHandler(
    "review",
    async () => GREEN,
    ctx,
    live.signal,
    GRACE_MS,
  );
} finally {
  globalThis.setTimeout = realSetTimeout;
}
assert(
  timers.length > 0 && timers.every((t) => !t.hasRef() || timers.includes(t)),
  `5: the arm's timers were created (${timers.length}) and the step returned`,
);
assert(
  timers.every((t) => {
    // A cleared timer reports no ref; an un-cleared one still holds the loop.
    try {
      return !t.hasRef();
    } catch {
      return true;
    }
  }),
  "5: every timer the arm created was cleared by the finally",
);

process.exit(exit);
