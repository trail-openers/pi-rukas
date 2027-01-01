/**
 * spawn-budget-arms — a child's own bounds, armed as one thing (#1560, #1991).
 *
 * `spawnSpecialist` gives a child two kinds of bound and they must be armed
 * from one place, because a child that can see its deadline and a deadline that
 * ends it are the same number read twice:
 *
 *   - the per-child RUN BOUND (`armChildBound`, spawn-child-bound.ts): the wall
 *     clock that steers the child to wrap up and then ends it. The child never
 *     sees this one coming; it just arrives.
 *   - the budget-PROGRESS steer (#1991, budget-progress.ts): the same bound
 *     announced in advance, at half ("turn 20 of 40") and again at close-out
 *     ("commit your work now" / "report your findings now"). This is the half of
 *     the fix that costs the child nothing — a child told where it stands stops
 *     overrunning it, which is what the corpus of overrunners never did.
 *
 * Arming them together is what keeps the pair honest. Both read the same
 * `childBoundSchedule`, anchored at the spawn's `start`, so the minutes the
 * child reads are the minutes the bound will actually grant — including under a
 * cycle-deadline clamp, which shortens both or neither. And both decide "can
 * this child commit?" from the same `(role, cwd)` pair, so the close-out steer
 * never tells a child to commit into a tree it does not own, and the run bound's
 * done-signal never credits a commit it could not have made.
 *
 * The steer is ON whenever a bound is armed, whatever the role and whatever the
 * path: the motivating overrunners were lens children burning twenty minutes on
 * a 20-line diff and a build child killed at 401/400 turns, and neither is a
 * developer with a driver-supplied bound. A caller that already paces a child
 * some other way (a deck-steered driver child) passes `budgetProgress: false`.
 *
 * Split out of `spawn.ts` for the §12 size cap, which that file sits against.
 */

import type { ChildProcess } from "node:child_process";
import type { Writable } from "node:stream";
import {
  type BudgetProgressSteer,
  budgetProgressClock,
  createBudgetProgressSteer,
} from "./budget-progress.ts";
import type { SteerDelivery, SteerSource } from "./dispatch-steer.ts";
import {
  type ChildBound,
  type ChildBoundSchedule,
  armChildBound,
  capsEnabled,
  childBoundGraceMs,
  childBoundSchedule,
} from "./spawn-child-bound.ts";
import { childHasExited } from "./spawn-support.ts";

/** The bound options the two arms read, as `SpawnOptions` declares them. */
export interface SpawnBudgetOpts {
  /** #1991 — the denominator the progress steer reports against. A turns
   *  breach is ended by the caller's abort, not here, so this lever paces. */
  budgetTurns?: number;
  /** #3043 — the tokens denominator, the same number `armBudget`'s tokens lever
   *  aborts at. Absent or `<= 0` means no tokens lever; the used figure arrives
   *  per usage event from the pump, which holds the child's running tally. */
  budgetTokens?: number;
  /** #1560 — the run bound's ms. The lever that both paces and stops. */
  childBoundMs?: number;
  /** #2660 — the grace between this child's wrap-up steer and its kill, ms. Absent means
   *  the configured `childBoundGraceMs()`. A step whose bound was derived from the run's
   *  deadline passes what the deadline still owns, so the kill lands inside deadline plus
   *  the handoff allowance instead of a full grace past it. The derivation floors it, so
   *  a bound never arrives with 0 — a bound with no grace would kill with no steer. */
  childBoundGraceMs?: number;
  /** The registry id the progress steer delivers through when the caller has no
   *  steer seam of its own but registered a handle (a lens child's deck key). */
  budgetSteerDeckKey?: string;
  /** False stands the progress steer off for a child the caller paces some
   *  other way. Absent means ON, which is the point of #1991. */
  budgetProgress?: boolean;
  /** The driver's steer seam; without one both advisories go to `stdin`. An
   *  explicit `false` says the line did not reach the child, which leaves the
   *  progress steer's stage open so the next turn retries it. */
  onSteer?: SteerDelivery;
  /** The lean proof reviewer writes checks but must never commit them. */
  reviewerSeat?: true;
}

export interface ChildBounds {
  /** The run bound: wrap-up steer, then the end. `stop()` in the spawn's `finally`. */
  childBound: ChildBound;
  /** The progress steer. `stop()` in the spawn's `finally`. */
  budgetProgress: BudgetProgressSteer & {
    /** True when this spawn armed at least one lever that can actually fire,
     *  i.e. the #546 nudge is off. Under `PI_ENSEMBLE_DISPATCH_CAPS=0` the run
     *  bound is inert, so a minutes-only lever is NOT armed and the nudge is not
     *  silenced by a bound that will never kill. */
    armed: () => boolean;
  };
}

/**
 * The ONE way a child's bound becomes timers: the grace the caller armed with (or the
 * configured one), then the spawn's own `childBoundSchedule` anchored at the spawn's
 * `start`. Exported because a case that pins where a deadline-derived kill lands must
 * read the SAME two numbers the spawn will arm, and a schedule it computed for itself
 * is arithmetic nobody shipped.
 */
export function childBoundScheduleFor(opts: SpawnBudgetOpts, start: number): ChildBoundSchedule {
  return childBoundSchedule(
    opts.childBoundMs ?? 0,
    opts.childBoundGraceMs ?? childBoundGraceMs(),
    start,
  );
}

/** A child that can commit: a developer with a tree of its own, except the
 * proof-review seat, whose checks are evidence for the driver rather than work
 * to land. One definition, read by both arms — the wrap-up steer's done-signal
 * and the close-out instruction must agree or one of them lies. */
function commitsWork(spec: { role: string; cwd?: string }, reviewerSeat?: true): boolean {
  return spec.role === "developer" && spec.cwd !== undefined && reviewerSeat !== true;
}

/**
 * Arm both of a child's bounds. Cheap and side-effect-free apart from the
 * timers `armChildBound` starts, all of which the returned `stop()` clears.
 */
export function armChildBounds(o: {
  spec: { role: string; cwd?: string };
  opts: SpawnBudgetOpts;
  child: ChildProcess;
  /** The spawn's shared supervisor flags — the object every watcher of this
   *  child reads, so all of them agree on whether it still lives. */
  flags: {
    childExited: () => boolean;
    aborted: () => boolean;
    timedOut: () => boolean;
    inactivityKilled: () => boolean;
    toolInactivityKilled: () => boolean;
  };
  /** The spawn's effective cwd, which the run bound shells out to for its
   *  committed-work check (it is NOT `spec.cwd`, which may be unset). */
  cwd: string;
  stdin: Writable;
  /** The spawn's start, so both bounds count the child's whole life. Both arms
   *  read this ONE instant — the schedule the child is paced against and the
   *  timers that end it must come from the same `now`. */
  start: number;
  /** #3043 — the spawn's cumulative-token tally, read per turn for the progress
   *  steer's tokens lever. Absent means this spawn has no tokens pump to read —
   *  `spawn.ts` always supplies it, and the steer ignores the ceiling without it
   *  so a caller that cannot report spend never paces a child on tokens. The tally
   *  is read on assistant turns and tool-result usage events. */
  tokens?: () => number;
  /** #1827 — true once a DIFFERENT killing bound has armed. Both advisories
   *  stand down on it: a child that is already being ended needs no advice. */
  boundArmed: () => boolean;
  /** The prompt's `agent_end` arrived (the spawn's `promptCompleted`). */
  reported: () => boolean;
  /** Test seam for the run bound's committed-work read (`armChildBound`'s own `head`). A case
   *  that WATCHES a real kill of a COMMITTING child must answer it, or the bound's settled-check
   *  never settles and the kill never lands. Production callers pass none. */
  head?: (cwd: string) => Promise<string | undefined>;
  /** Test seam notified the instant the bound's kill runs, BEFORE the signal is delivered. A
   *  case times the kill this way and still observes the real `killProcessTree` path. Absent
   *  is the production shape (a spawn already installs its own #1863 kill seam on its child). */
  onKill?: () => void;
  onSteer?: SteerDelivery;
}): ChildBounds {
  const graceMs = o.opts.childBoundGraceMs ?? childBoundGraceMs();
  // ONE schedule, from one `graceMs` and the spawn's own `start`, handed to BOTH
  // arms: `armChildBound` starts its timers from it and the progress steer paces
  // against it. Asking the schedule twice — once per arm, at two instants — is
  // how the child ends up told time the bound will not grant. `childBoundScheduleFor`
  // is the same call a case reads to pin where the kill lands, so the two cannot
  // disagree about the grace.
  const schedule = childBoundScheduleFor(o.opts, o.start);
  const childBound = armChildBound({
    child: o.child,
    boundMs: o.opts.childBoundMs,
    cwd: o.cwd,
    onSteer: o.onSteer,
    stdin: o.stdin,
    reported: o.reported,
    childExited: o.flags.childExited, // #1847 — the same seam every supervisor uses.
    preempted: () =>
      o.flags.aborted() ||
      o.flags.timedOut() ||
      o.flags.inactivityKilled() ||
      o.flags.toolInactivityKilled(),
    commits: commitsWork(o.spec, o.opts.reviewerSeat),
    boundArmed: o.boundArmed,
    graceMs,
    schedule,
    ...(o.head === undefined ? {} : { head: o.head }),
    ...(o.onKill === undefined ? {} : { onKill: o.onKill }),
  });

  const turns = o.opts.budgetTurns;
  const tokens = o.opts.budgetTokens;
  const boundMs = o.opts.budgetProgress === false ? undefined : o.opts.childBoundMs;
  const turnsArmed = o.opts.budgetProgress === false ? false : turns !== undefined && turns > 0;
  // #3043 — a tokens ceiling paces exactly like a turns ceiling: the abort that ends
  // the child is the caller's, and the steer is the half that costs nothing. The used
  // figure is not held here — `o.tokens()` reads the spawn's own `RunningState`, the
  // same tally `armBudget`'s hook compares against its ceiling.
  const tokensArmed =
    o.opts.budgetProgress === false
      ? false
      : tokens !== undefined && tokens > 0 && o.tokens !== undefined;
  // The run bound is inert under `PI_ENSEMBLE_DISPATCH_CAPS=0` (`armChildBound`
  // returns before it arms a timer), so a minutes lever armed there is armed in
  // no sense the child can feel — and `armed()` gates the #546 turn nudge, which
  // must not be silenced by a bound that will never kill.
  const minutesArmed = boundMs !== undefined && boundMs > 0 && capsEnabled();
  // The minutes lever reads the SAME schedule object `armChildBound` was handed
  // above, anchored at the spawn's `start`, so the minutes the child sees are
  // the minutes the bound will grant — including under a cycle-deadline clamp,
  // which shortens both or neither.
  const clock = minutesArmed ? budgetProgressClock(schedule, o.start) : undefined;

  const steer = createBudgetProgressSteer({
    role: o.spec.role,
    commits: commitsWork(o.spec, o.opts.reviewerSeat),
    ...(turnsArmed ? { turns } : {}),
    ...(tokensArmed ? { tokens } : {}),
    ...(clock === undefined ? {} : { clock }),
    ...(o.opts.onSteer ? { onSteer: o.opts.onSteer } : {}),
    ...(o.opts.budgetSteerDeckKey ? { deckKey: o.opts.budgetSteerDeckKey } : {}),
    stdin: o.stdin,
    boundArmed: o.boundArmed,
    // The project's ONE liveness predicate, asked the way every other
    // supervisor of this child asks it. Advice to a child that is already gone
    // is noise written to a pipe nobody is reading.
    exited: () => childHasExited(o.flags, o.child),
  });
  const active = turnsArmed || minutesArmed || tokensArmed;
  return {
    childBound,
    budgetProgress: { ...steer, armed: () => active },
  };
}
