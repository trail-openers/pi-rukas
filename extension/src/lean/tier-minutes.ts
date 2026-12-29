/**
 * lean/tier-minutes — how long one run of a project's own checks may take.
 *
 * `verify.tierMinutes` of `.pi/work.json` bounds each run of `verify.fast`, `verify.full` and the
 * project roster. It is the project's word because the project knows its suite. The host's deadline
 * still cuts a run that has less time left. The `ci` step keeps its own row, `budgets.ci.minutes`.
 */

/** Without the setting a tier gets half an hour: most suites that need longer hang. */
export const TIER_TIMEOUT_MS = 30 * 60_000;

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

/** The bound of one tier run under this project's settings. */
export function tierTimeoutMs(verify: { tierMinutes?: number }): number {
  return verify.tierMinutes === undefined ? TIER_TIMEOUT_MS : verify.tierMinutes * 60_000;
}
