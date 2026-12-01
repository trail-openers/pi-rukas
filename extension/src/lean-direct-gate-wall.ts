/**
 * lean-direct-gate-wall — the ONE reader of the direct gate's wall.
 *
 * The direct gate (`lean-direct-verify.ts`) is telemetry: it never routes and never drops the
 * delivered head. An operator may bound the whole gate. A leg that would start past the wall, or is
 * cut by it, records a refusal naming the wall, so the verdict is `unknown`, which is disclosure only.
 *
 * `PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS`: a positive integer is that many milliseconds; absent,
 * unreadable or `"0"` is no wall (#2759 — the 10-minute default was a guess that cannot know the
 * suite's or the endpoint's speed). Each leg keeps its own per-run timeout, so a hung suite still ends.
 */

/** The direct gate's wall in milliseconds, or `undefined` for no wall. */
export function directGateWallMs(): number | undefined {
  const raw = process.env.PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS;
  if (raw === undefined || !/^[0-9]+$/.test(raw)) return undefined;
  const n = Number(raw);
  return n > 0 ? n : undefined;
}
