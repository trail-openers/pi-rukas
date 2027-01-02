/**
 * lean-direct-gate-wall — the ONE reader of the direct gate's wall, and the clock its legs run under.
 *
 * The direct gate (`lean-direct-verify.ts`) is telemetry: it never routes and never drops the
 * delivered head. Two things bound it. The host deadline always does: the engine checks it only
 * between steps, so each leg is clamped to what the deadline leaves outside the handoff allowance
 * (`clampToCycleDeadline`, the rule `ci`'s full tier uses). An operator may also set a wall. A leg
 * that would start past either, or is cut by it, records a refusal naming which, so the verdict is
 * `unknown`, which is disclosure only.
 *
 * `PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS`: a positive integer is that many milliseconds; absent or
 * `"0"` is no wall (#2759 — the 10-minute default was a guess that cannot know the suite's or the
 * endpoint's speed); anything else is no wall, with a warning. Each leg keeps its own per-run
 * timeout, so a hung suite still ends.
 */
import { clampToCycleDeadline, handoffAllowanceMs } from "./lean/deadline.ts";
import { REVIEW_DEADLINE_RESERVE_MS } from "./lean/review-bound.ts";
import { traceWarn } from "./trace.ts";

const WALL_ENV = "PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS";

/** The direct gate's wall in milliseconds, or `undefined` for no wall. */
export function directGateWallMs(): number | undefined {
  const raw = process.env[WALL_ENV]?.trim();
  if (raw === undefined || raw === "" || raw === "0") return undefined;
  const n = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
  if (n > 0) return n;
  traceWarn(`${WALL_ENV}="${raw}" is not a whole number of ms — no wall`);
  return undefined;
}

/**
 * The room the `direct` gate leaves before the deadline on top of the handoff allowance (#2760): the
 * review reserve, plus HALF of what the deadline leaves above the review's own stop line (allowance
 * plus reserve, `review-bound.ts`) when the gate starts. The gate is telemetry and the proof review is
 * the step that can change the head, so the gate never takes more of that room than it leaves the
 * review: a slow suite near the deadline is cut at the midpoint, and publish and review start with at
 * least the share the gate had. Derived from the deadline and the reserve alone; a gate that finishes
 * inside its half is untouched.
 */
export function directGateReserveMs(deadlineMs: number | undefined, now: number): number {
  if (deadlineMs === undefined) return REVIEW_DEADLINE_RESERVE_MS;
  const above = deadlineMs - now - handoffAllowanceMs() - REVIEW_DEADLINE_RESERVE_MS;
  return REVIEW_DEADLINE_RESERVE_MS + Math.max(0, Math.floor(above / 2));
}

/** The end of every {@link GateClock.why}, so a reader of a recorded reason can tell a cut gate. */
const CUT = "was reached before this leg could finish";

/**
 * Whether the gate's clock cut or refused a leg, read off the recorded reason: once the clock is spent
 * the gate's LAST leg is refused by it too, and the reason's clip keeps the tail.
 */
export function gateWasCut(reason: string): boolean {
  return reason.endsWith(CUT);
}

/** What the gate's legs may still spend, and why a leg was cut. */
export interface GateClock {
  left: () => number;
  /** Deadline-only room left after the gate's reserve and handoff allowance. */
  deadlineLeft: () => number;
  why: () => string;
}

/** Why a base leg was not asked when the cycle cannot also fund the review. */
export const DIRECT_BASE_SKIP_REASON =
  "base legs skipped: insufficient cycle room for the gate and review reserves";

/**
 * Base comparisons need their own reserve in addition to the review's. A direct gate has already
 * set aside its review share in `reserveMs`; an adoption's zero-reserve clock has not, so it needs
 * both reserves before a base leg is safe.
 */
export function directBaseLegsSkipped(
  deadlineLeft: number,
  reserveMs: number = REVIEW_DEADLINE_RESERVE_MS,
): boolean {
  if (!Number.isFinite(deadlineLeft)) return false;
  const needed = REVIEW_DEADLINE_RESERVE_MS * (reserveMs === 0 ? 2 : 1);
  return deadlineLeft < needed;
}

/**
 * The gate's clock: the tighter of the operator's wall and the host deadline less the handoff
 * allowance and `reserveMs`. The `direct` step passes {@link directGateReserveMs}, so a cut gate still
 * leaves publish and review their room (the engine starts no step inside the allowance alone); a
 * gate already inside review, the adoption's, passes 0.
 */
export function gateClock(
  deadlineMs: number | undefined,
  now: () => number,
  reserveMs: number,
): GateClock {
  const wallMs = directGateWallMs();
  const started = Date.now();
  const wallLeft = (): number =>
    wallMs === undefined ? Number.POSITIVE_INFINITY : wallMs - (Date.now() - started);
  const deadlineLeft = (): number => {
    try {
      if (deadlineMs === undefined) return Number.POSITIVE_INFINITY;
      return clampToCycleDeadline(
        deadlineMs - reserveMs,
        now(),
        Number.POSITIVE_INFINITY,
        "direct gate leg",
      );
    } catch {
      return 0;
    }
  };
  return {
    left: () => Math.min(wallLeft(), deadlineLeft()),
    deadlineLeft,
    why: () =>
      deadlineLeft() <= wallLeft()
        ? `the cycle deadline, less the handoff allowance${reserveMs > 0 ? " and the room kept for publish and the review" : ""}, ${CUT}`
        : `the direct gate's wall of ${String(wallMs)} ms ${CUT}`,
  };
}
