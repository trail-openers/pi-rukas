/**
 * lean/review-bound — the `review` STEP's own wall clock, and what a stop says.
 *
 * The step buys its children serially, each inside its own per-child bound, so without
 * a step clock the total is unbounded and starves publish, ci and land.
 *
 * Two levers and an out: the **step budget** (`budgets.review.minutes`, read verbatim
 * — no new knob); the **deadline reserve**, `handoffAllowanceMs` PLUS
 * {@link REVIEW_DEADLINE_RESERVE_MS} for publish, ci and land, which the engine's
 * BETWEEN-steps deadline check cannot protect because it never looks while a step
 * runs; and the **caps master switch**, under which neither lever stops anything and
 * `inert` says so rather than reporting a disabled bound. The clock is the DURABLE
 * record, not a closure — the spend comes off this attempt's `startedAt`, so a resumed
 * attempt cannot be handed a whole budget again. **A stop is not one verdict** (nothing
 * reviewed, a clean first round, and a pushed fix route three ways): the step owns those
 * readings, this module the clock and the stop's shape.
 */
import { capsEnabled } from "../spawn-child-bound.ts";
import { MINUTE_MS, handoffAllowanceMs } from "./deadline.ts";
import type { HandlerCtx } from "./engine.ts";

/// The time publish, ci and land still need when this step is asked to stop, ON TOP
/// of `handoffAllowanceMs` — added to, never replacing, so the engine's own deadline
/// checks keep comparing against the allowance alone.

export const REVIEW_DEADLINE_RESERVE_MS = 15 * 60_000;

/// What the step's clock says, and the stop it describes. `live` past a lever means
/// dispatch nothing further; `inert` means the caps master switch is off, so the step
/// stops nothing and says so. `limit`/`value`/`reason` are present exactly when a stop
/// exists and are the record's own fields, never `budgetSentence`'s wording.
export interface StepStop {
  live: boolean;
  inert: boolean;
  limit?: "step-minutes" | "cycle-deadline";
  /** Minutes spent, the number the disclosure prints. */
  usedMinutes: number;
  value?: number;
  reason?: string;
}

/// Where the review step stands against its two levers, right now — asked at every
/// dispatch point, since a bound read once would bound only the first child.
/// The budget's minutes are read verbatim; 0 or absent is no step wall (#2753).
export function stepBound(ctx: HandlerCtx, budgetMinutes: number, now: number): StepStop {
  const minutes = Math.max(0, budgetMinutes);
  // The newest review entry is this attempt's own, so a handler driven outside the
  // engine still measures from the start the durable log recorded.
  let at = now;
  for (const step of ctx.steps) if (step.state === "review") at = step.startedAt;
  const usedMs = Math.max(0, now - at);
  const left = ctx.run.deadlineMs === undefined ? undefined : ctx.run.deadlineMs - now;
  const overBudget = minutes > 0 && usedMs >= minutes * MINUTE_MS;
  const insideReserve = left !== undefined && left <= reserveMs();
  const limit = overBudget ? "step-minutes" : insideReserve ? "cycle-deadline" : undefined;
  const live = limit !== undefined && capsEnabled();
  const usedMinutes = Math.max(0, Math.ceil(usedMs / MINUTE_MS));
  const reserve = reserveMinutes();
  if (!live) return { live, inert: !capsEnabled(), usedMinutes };
  const deadline = `cycle deadline left ${String(Math.max(0, Math.round((left ?? 0) / MINUTE_MS)))} min, inside the ${String(reserve)} min reserve for publish, ci, land and handoff`;
  return {
    live,
    inert: !capsEnabled(),
    limit,
    usedMinutes,
    value: limit === "step-minutes" ? minutes : reserve,
    reason: `review STEP stopped: ${limit === "step-minutes" ? `minutes budget ${String(minutes)} exceeded` : deadline} (used ${String(usedMinutes)})`,
  };
}

/** The whole reserve: what handoff needs, plus what the later steps need; and the
 * same in minutes, the number the deadline sentence quotes so one line separates a
 * step bound from a host deadline. */
function reserveMs(): number {
  return handoffAllowanceMs() + REVIEW_DEADLINE_RESERVE_MS;
}
function reserveMinutes(): number {
  return Math.round(reserveMs() / MINUTE_MS);
}

/**
 * What the `review` step records when its OWN clock stopped it: the wave it reached, the lanes that
 * never got a verdict, and the stop's own sentence. Lane names are neutralised and count-capped by
 * the writer; the loader refuses a record that breaks these bounds.
 */
export interface ReviewBoundRecord {
  wave: "full" | "fix";
  unreviewedLanes: string[];
  reason: string;
}

/// How many lane names one disclosure lists (the rest are counted, not named), and the
/// longest stop sentence the record may hold — its own reason bound plus the digit slack
/// the deadline sentence's two number slots carry. Owned where the disclosure is written,
/// so the validator bounds the field by its writer.
export const LANES_CAP = 8;
export const MAX_REASON_CHARS = 320;
