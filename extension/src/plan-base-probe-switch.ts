/** The one reader for the /plan base-probe compatibility switch. */
export function planBaseProbeEnabled(): boolean {
  return process.env.PI_ENSEMBLE_PLAN_BASE_PROBE !== "0";
}
