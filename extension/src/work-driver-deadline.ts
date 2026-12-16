/**
 * work-driver-deadline — the cycle clock's shared reader, kept for the lean
 * driver and its headless verb. The ladder lives here and is read by both the
 * arm and the warning from one call, so the line cannot disagree with the run.
 *
 * Precedence, highest first: `PI_ENSEMBLE_CYCLE_DEADLINE` (an absolute epoch ms)
 * always outranks everything — it is what a host that owns the clock said. Then,
 * while `PI_ENSEMBLE_TIMEOUT_FLAG_PRECEDENCE` is on (its shipped default), the
 * `--timeout` flag a caller passed explicitly. Then `PI_ENSEMBLE_CYCLE_BUDGET_MS`.
 * A malformed value — including an epoch in seconds — is UNSET, traced, never a
 * failure: the deadline is an operator affordance, not a correctness gate.
 */

import { trace, traceWarn } from "./trace.ts";
import {
  SWITCH,
  timeoutFlagPrecedenceEnabled,
} from "./work-driver-timeout-flag-precedence-switch.ts";

const MINUTE_MS = 60_000;

/** #1742 — one lens round's floor, stated ONCE: a round shorter than this is
 *  not worth starting. */
export const LENS_REVIEW_MIN_USEFUL_MS = 10 * MINUTE_MS;

/** The floor a step must have left to be worth starting, per step. */
export const MIN_USEFUL_MS: Partial<Record<string, number>> = {
  "lens-review": LENS_REVIEW_MIN_USEFUL_MS,
};

/** Epoch-ms floor: a smaller number is not an epoch (a seconds-epoch is caught
 *  here and reported as the operator error it is). */
const EPOCH_MS_FLOOR = 1e12;

/** A cycle budget in ms, branded so no caller can hand the resolver an ordinary
 *  number that was never the host's word for how long the cycle may run. */
export type CycleBudgetMs = number & { readonly __cycleBudgetMs: unique symbol };

/** The `--timeout` flag's value as a budget. */
export function flagBudgetMs(timeoutMs: number | undefined): CycleBudgetMs | undefined {
  return timeoutMs === undefined ? undefined : (timeoutMs as CycleBudgetMs);
}

const FLAG_NAME = "--timeout";
const BUDGET = "PI_ENSEMBLE_CYCLE_BUDGET_MS";
const ABSOLUTE = "PI_ENSEMBLE_CYCLE_DEADLINE";

/** Which arm owns the clock. */
export type PrecedenceWinner = "deadline" | "flag" | "budget";

/** What the reader honoured, in the shape the operator-facing line reads. */
export interface PrecedenceVerdict {
  winner: PrecedenceWinner;
  resolved: number;
  flagArm: number;
  now: number;
  envWeighed: number | undefined;
  switchOn: boolean;
}

interface Precedence {
  winner: PrecedenceWinner;
  deadline: number;
  envWeighed: number | undefined;
  now: number;
  switchOn: boolean;
}

/**
 * The ladder, read once. The warning is built from the same verdict the arm
 * came from, so the line can never describe a switch state different from the
 * one that chose the winner.
 */
function precedence(
  env: Record<string, string | undefined>,
  now: number,
  flag?: CycleBudgetMs,
): Precedence | undefined {
  const switchOn = timeoutFlagPrecedenceEnabled();
  const abs = env.PI_ENSEMBLE_CYCLE_DEADLINE;
  if (abs !== undefined && abs !== "") {
    const v = Number(abs);
    if (Number.isFinite(v) && v >= EPOCH_MS_FLOOR)
      // The absolute arm outranks the flag with or without the switch, so its line is not a
      // switch row: the knob does not move it, and the remedy tail says exactly that.
      return { winner: "deadline", deadline: v, envWeighed: v, now, switchOn };
    trace(
      Number.isFinite(v) && v > 0
        ? `work-driver: ${ABSOLUTE}=${abs} looks like epoch SECONDS — it must be epoch ms; ignored`
        : `work-driver: ${ABSOLUTE}=${abs} is not a finite positive epoch ms — ignored`,
    );
    return undefined;
  }
  const raw = env.PI_ENSEMBLE_CYCLE_BUDGET_MS;
  if (raw === undefined || raw === "")
    return flag === undefined
      ? undefined
      : {
          winner: "flag",
          deadline: now + flag,
          envWeighed: undefined,
          now,
          switchOn,
        };
  const budget = Number(raw);
  if (!Number.isFinite(budget) || budget <= 0) {
    trace(`work-driver: ${BUDGET}=${raw} is not a finite positive duration — ignored`);
    // A malformed budget is UNSET, not an arm: no deadline on either switch arm.
    return undefined;
  }
  const budgetDeadline = now + budget;
  if (flag === undefined)
    return { winner: "budget", deadline: budgetDeadline, envWeighed: budget, now, switchOn };
  const flagDeadline = now + flag;
  if (!switchOn)
    return { winner: "budget", deadline: budgetDeadline, envWeighed: budget, now, switchOn };
  return { winner: "flag", deadline: flagDeadline, envWeighed: budget, now, switchOn };
}

/** The two names the warning has to use verbatim: the flag is spelled as the caller typed it. */

/**
 * The line for a caller whose `--timeout` did not win: a disagreement between
 * what the caller asked and what the exported budget said, or the switch's off
 * arm where the budget outranks the flag. Silent when there is nothing to
 * report — no flag, no env arm the reader honoured, the off arm, or the two
 * durations resolving to one epoch.
 */
export function warnTimeoutFlagPrecedence(
  armed: PrecedenceVerdict | undefined,
  flagBudgetMs: number | undefined,
  what: string,
): void {
  if (
    flagBudgetMs === undefined ||
    armed === undefined ||
    // No env arm the reader honoured stood against the flag, so the flag armed the run alone:
    // no budget at all, or a value the reader rejected (`abc`, `-5`, `0`), is "no
    // disagreement", and silent.
    armed.envWeighed === undefined ||
    // The off arm logs nothing at all. `"0"` promises the tree with no switch back, and that
    // tree wrote no line for an overridden flag whichever arm it honoured.
    !armed.switchOn ||
    // The env's arm IS the flag's arm: both durations resolve to one epoch, so the run holds
    // what the caller asked for and the `=0` remedy would put back a budget already worth that
    // arm.
    armed.now + armed.envWeighed === armed.flagArm
  )
    return;
  // Each arm is quoted in the unit its own docs row documents — the budget a DURATION, the
  // deadline an absolute epoch — so the operator reads back the number they set.
  const loser =
    armed.winner === "deadline"
      ? `${ABSOLUTE}=${String(armed.envWeighed)}`
      : `${BUDGET}=${String(armed.envWeighed)}`;
  const won = armed.winner === "deadline" ? ABSOLUTE : armed.winner === "flag" ? FLAG_NAME : BUDGET;
  // Every line names the knob and what it does to THIS row: on the budget rows `=0` puts the
  // exported budget back above the flag; on an absolute deadline's row it says the knob does
  // not move an absolute arm, which outranks the flag either way.
  const remedy =
    armed.winner === "deadline"
      ? `; ${SWITCH}=0 does not move ${ABSOLUTE} above the flag`
      : `; ${SWITCH}=0 puts the exported budget back above the flag`;
  traceWarn(
    `${what}: ${FLAG_NAME}=${String(armed.flagArm)} against ${loser} — ${won} wins (the run's deadline is ${String(armed.resolved)})${remedy}`,
  );
}

/**
 * Resolve the cycle's deadline ms. The persisted absolute wins while a duration
 * is set — re-resolving it at every boundary (or on resume) would restart the
 * clock and never park.
 */
export function resolveCycleDeadline(
  env: Record<string, string | undefined>,
  persisted: number | undefined,
  now: number,
  flag?: CycleBudgetMs,
): number | undefined {
  return cycleDeadlineVerdict(env, persisted, now, flag)?.resolved;
}

/**
 * What `resolveCycleDeadline` honoured, in the shape the operator-facing line
 * reads — or `undefined` where no arm applies.
 */
export function cycleDeadlineVerdict(
  env: Record<string, string | undefined>,
  persisted: number | undefined,
  now: number,
  flag?: CycleBudgetMs,
): PrecedenceVerdict | undefined {
  const armed = precedence(env, now, flag);
  if (armed === undefined) return undefined;
  const keeps = typeof persisted === "number" && Number.isFinite(persisted) && persisted > 0;
  return {
    winner: armed.winner,
    resolved: keeps ? persisted : armed.deadline,
    flagArm: flag === undefined ? armed.deadline : now + flag,
    envWeighed: armed.envWeighed,
    now: armed.now,
    switchOn: armed.switchOn,
  };
}

/** Read a cycle state's deadline at `now`: the persisted absolute first, then the ladder. */
export function readCycleDeadline(
  state: { pipelineState: { cycleDeadlineMs?: number } },
  now: number,
): number | undefined {
  return resolveCycleDeadline(process.env, state.pipelineState.cycleDeadlineMs, now);
}
