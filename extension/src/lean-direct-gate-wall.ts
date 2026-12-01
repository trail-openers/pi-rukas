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
import { clampToCycleDeadline } from "./lean/deadline.ts";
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

/** What the gate's legs may still spend, and why a leg was cut. */
export interface GateClock {
  left: () => number;
  why: () => string;
}

/**
 * The gate's clock: the tighter of the operator's wall and the host deadline less the handoff
 * allowance and `reserveMs`. The `direct` step passes the review reserve, so a cut gate still leaves
 * publish and review their room (the engine starts no step inside the allowance alone); a proof-fix
 * round's gate, already inside review, passes 0.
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
    why: () =>
      deadlineLeft() <= wallLeft()
        ? `the cycle deadline, less the handoff allowance${reserveMs > 0 ? " and the review reserve" : ""}, was reached before this leg could finish`
        : `the direct gate's wall of ${String(wallMs)} ms was reached before this leg could finish`,
  };
}
