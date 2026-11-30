/**
 * lean-direct-gate-wall — the ONE reader of the direct gate's wall.
 *
 * The direct gate (`lean-direct-verify.ts`) is telemetry: it never routes and never drops the
 * delivered head. Unbounded, it ran the project's full suite at head and base, which costs tens of
 * minutes on a large suite for a verdict nothing acts on. The wall bounds the whole gate. A leg that
 * would start past the wall, or is cut by it, records a refusal naming the wall, so the verdict is
 * `unknown`, which is disclosure only.
 *
 * `PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS`: absent or unreadable is the shipped default
 * (`DIRECT_GATE_WALL_DEFAULT_MS`); a positive integer is that many milliseconds; the literal `"0"` is
 * no wall, which is the previous release's behaviour.
 */

/** The shipped default: ten minutes. */
export const DIRECT_GATE_WALL_DEFAULT_MS = 10 * 60_000;

/** The direct gate's wall in milliseconds, or `undefined` for no wall. */
export function directGateWallMs(): number | undefined {
  const raw = process.env.PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS;
  if (raw === "0") return undefined;
  if (raw === undefined || !/^[0-9]+$/.test(raw)) return DIRECT_GATE_WALL_DEFAULT_MS;
  const n = Number(raw);
  return n > 0 ? n : DIRECT_GATE_WALL_DEFAULT_MS;
}
