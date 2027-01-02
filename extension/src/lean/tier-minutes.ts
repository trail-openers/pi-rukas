/**
 * lean/tier-minutes — how long one run of a project's own checks may take.
 *
 * `verify.tierMinutes` of `.pi/work.json` bounds each run of `verify.fast`, `verify.full` and the
 * project roster. It is the project's word because the project knows its suite. The host's deadline
 * still cuts a run that has less time left. The `ci` step keeps its own row, `budgets.ci.minutes`.
 * Independently, one project process has a last-resort hang guard; it is not a tier default.
 */

/** A day. More is a typing error, and no host runs a cycle that long. */
const TIER_MINUTES_MAX = 24 * 60;

/** Why `verify.tierMinutes` is not usable, or undefined when it is or is absent. */
export function tierMinutesProblem(minutes: unknown): string | undefined {
  if (minutes === undefined) return undefined;
  if (
    typeof minutes === "number" &&
    Number.isInteger(minutes) &&
    minutes >= 1 &&
    minutes <= TIER_MINUTES_MAX
  )
    return undefined;
  return `.pi/work.json verify.tierMinutes must be a whole number from 1 to ${TIER_MINUTES_MAX}`;
}

/** The bound of one tier run under this project's settings, or no wall when unset. */
export function tierTimeoutMs(verify: { tierMinutes?: number }): number | undefined {
  return verify.tierMinutes === undefined ? undefined : verify.tierMinutes * 60_000;
}

/** The tightest finite bound supplied, or no bound when every input is absent. */
export function tighterTierTimeout(...bounds: Array<number | undefined>): number | undefined {
  const set = bounds.filter((b): b is number => b !== undefined && Number.isFinite(b));
  return set.length === 0 ? undefined : Math.min(...set);
}

/**
 * Last-resort wall for ONE project process, not a tier budget. A suite may legitimately outlive
 * the retired 30-minute tier default; this guard is deliberately above it and matches the existing
 * one-hour tool-inactivity horizon. It ends only a process that outlives even that last-resort
 * window. An explicit tier setting replaces that default; a host deadline can shorten either.
 */
export const VERIFY_PROCESS_TIMEOUT_MS = 60 * 60_000;

/** The effective timeout for one verify process, including its independent hang guard.
 *  The first argument is an explicit project/caller bound; later arguments are deadline clamps.
 *  An explicit bound wins over the default guard, while an absent one gets the guard clamped by them. */
export function verifyProcessTimeoutMs(
  ownMs?: number,
  ...deadlineMs: Array<number | undefined>
): number {
  const own = ownMs !== undefined && Number.isFinite(ownMs) ? ownMs : VERIFY_PROCESS_TIMEOUT_MS;
  const bound = tighterTierTimeout(own, ...deadlineMs);
  return bound === undefined ? own : Math.max(1, bound);
}
