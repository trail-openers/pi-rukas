/**
 * dispatch-budget-params — the PM-callable bounds of #1991, and what they arm.
 *
 * `dispatch_specialist` and `dispatch_parallel` both take `maxTurns` and
 * `maxMinutes`. Until now a PM could only write a time-box into the brief and
 * hope: a child never saw its own budget, so a 60-minute brief ran 80 minutes
 * and a 400-turn build child was killed at 401 with nothing committed. Passing
 * the bound here means the child is told where it stands at half and again at
 * close-out (budget-progress.ts), which is the half of the fix that costs the
 * child nothing.
 *
 * What the two levers actually do differs, and the difference is honest
 * doctrine rather than a subtlety: `maxMinutes` arms `childBoundMs`, the real
 * per-child wall clock (`spawn-child-bound.ts` steers it to wrap up, then ends
 * it). `maxTurns` is the denominator the progress steer reports against — the
 * turn count that ends a child is the caller's abort (as in `lean`'s
 * `armBudget`, which turns a turns breach into an `AbortController`), not a
 * spawn-side kill. So `maxTurns` paces; `maxMinutes` paces and stops.
 *
 * Validation is strict and refuses at the tool boundary: a bound the child
 * never got is worse than no bound, because the PM believes it armed one. A
 * non-integer (`1.5`), a string (`"20"`), a zero, or a value past the ceiling
 * all throw with the range in the message, so the model reads the fix rather
 * than guessing. Absent means no bound, exactly as before this parameter —
 * which is why `undefined` is the only value that may pass through untouched.
 */

import { childBoundGraceMs } from "./spawn-child-bound.ts";
import { spawnBackstopMs } from "./spawn-support.ts";

/** Turn ceiling: above it a "bound" is a backstop, not a budget, and Pi's own
 *  retry arithmetic stops being meaningful to report as a fraction. */
export const MAX_TURNS_LIMIT = 1000;
/** The largest `maxMinutes` whose bound can still end a child: an operator's
 *  spawn backstop (`PI_ENSEMBLE_SPAWN_TIMEOUT_MS`), less the wrap-up grace the
 *  bound spends before its kill. Past that the backstop ends the child first, so
 *  the bound is a number the PM believes it armed and the runtime never enforces.
 *  No backstop (the shipped default since #2759) is no ceiling: every bound is
 *  reachable. Read per call so an operator's knob is respected. */
export function maxMinutesLimit(): number | undefined {
  const backstop = spawnBackstopMs();
  if (backstop === undefined) return undefined;
  return Math.max(1, Math.floor((backstop - childBoundGraceMs()) / 60_000));
}

/** One accepted value, or the sentence that refuses it. */
function validate(
  name: string,
  value: unknown,
  ceiling: number | undefined,
  unit: string,
): number | undefined {
  if (value === undefined) return undefined;
  const range = ceiling === undefined ? "at least 1" : `between 1 and ${String(ceiling)}`;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(
      `${name} must be a whole number of ${unit} ${range} (got ${JSON.stringify(value)}).`,
    );
  }
  if (value < 1 || (ceiling !== undefined && value > ceiling)) {
    throw new Error(`${name} must be ${range} ${unit} (got ${String(value)}).`);
  }
  return value;
}

/** `maxTurns` for one spec's parameter object. Throws on anything not accepted. */
export function parseMaxTurns(value: unknown): number | undefined {
  return validate("maxTurns", value, MAX_TURNS_LIMIT, "turns");
}

/** `maxMinutes` for one spec's parameter object, in ms for `childBoundMs`. */
export function parseMaxMinutes(value: unknown): number | undefined {
  const minutes = validate("maxMinutes", value, maxMinutesLimit(), "minutes");
  return minutes === undefined ? undefined : minutes * 60_000;
}

/** `maxToolCalls` for one spec's parameter object. */
export function parseMaxToolCalls(value: unknown): number | undefined {
  return validate("maxToolCalls", value, undefined, "tool calls");
}

/** TypeBox descriptions, kept here so both tools state the same consequence,
 *  and a reader finds one definition rather than two. The static bounds live in
 *  the schemas as minimum/maximum; only the live minutes ceiling stays prose. */
export const MAX_TURNS_DESCRIPTION = `Optional turn bound. It paces only: the child is steered at 50% and 80% of it ("turn 20 of 40"), the 80% line telling it to commit (developer) or report its findings (every other role). It does NOT end the child — nothing kills at the turn bound. Use maxMinutes for a bound that stops the child.`;
export const MAX_MINUTES_DESCRIPTION = `Optional wall-clock bound in minutes. It paces and it stops: the child is steered at 50% and 80% of it with the minutes it has left, then steered to wrap up at the bound and ENDED once the wrap-up grace runs out — unless it committed or reported, in which case it is ended as done. A bound past what an operator's spawn wall-clock backstop grants is refused.`;
export const MAX_TOOL_CALLS_DESCRIPTION =
  "Optional hard tool-call ceiling. The child may make this many calls; the next call is refused, the child is told to report, and it is ended after a short bounded number of turns if it does not report.";

/**
 * The two #1991 bounds of one spec's parameter object, validated once and
 * spread into `spawnSpecialist`'s options. Read from the RAW params rather
 * than the stripped spec: `maxTurns`/`maxMinutes` are tool parameters, not
 * fields of `DispatchSpec`, and a spec-side field would let any internal
 * caller arm a child's bound without going through this boundary.
 */
export interface BudgetParams {
  maxTurns?: unknown;
  maxMinutes?: unknown;
  maxToolCalls?: unknown;
}

export function budgetArms(raw: BudgetParams): {
  budgetTurns?: number;
  childBoundMs?: number;
  toolCallCap?: number;
  budgetProgress?: true;
} {
  const turns = parseMaxTurns(raw.maxTurns);
  const boundMs = parseMaxMinutes(raw.maxMinutes);
  // The independent tool-call cap is parsed by the same dispatch boundary.
  const toolCallCap = parseMaxToolCalls(raw.maxToolCalls);
  if (turns === undefined && boundMs === undefined && toolCallCap === undefined) return {};
  // Both arms from the parsed values, never from the raw params: the parse is
  // what refuses a bound the child could never have honoured.
  return {
    ...(turns === undefined ? {} : { budgetTurns: turns }),
    ...(boundMs === undefined ? {} : { childBoundMs: boundMs }),
    ...(toolCallCap === undefined ? {} : { toolCallCap }),
    // ON whenever any lever armed — the whole point of #1991 is that a bounded
    // child is paced by default. The flag the cap session reads to stand the
    // #546 turn nudge down is set by `armed()` on the spawn side, not here.
    budgetProgress: true as const,
  };
}
