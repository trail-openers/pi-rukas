// lean/verify-roster-timing — the wall figures and types the roster reports for its legs.

/** What one roster leg cost, as the roster says it to the gate: the head run, the base run, and the
 *  edited files' base re-runs. A leg that never ran says nothing — silence is the absence of a figure,
 *  never a zero a reader could mistake for a run that took no time. */
export type RosterLegSeconds = { head?: number; base?: number; edited?: number };

/** The roster reports its own legs, because only it knows where its runs begin and end. */
export type RosterLegSink = (seconds: RosterLegSeconds) => void;

/**
 * Seconds one roster leg took, to two decimals — the figure the gate records per leg. The clock is
 * the gate's, threaded from `directVerifyOutcome` (`ctx.now`), so a driven case's frozen clock
 * decides what a leg cost; the figure then says that a leg RAN under that clock, and a leg under a
 * running clock still says what it cost.
 */
export function secondsOf(now: () => number, at: number): number {
  return Math.max(0, Math.round((now() - at) / 10) / 100);
}
