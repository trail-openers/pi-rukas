/** Whether /plan performs its diagnostic origin/<default> resolution probes. */
export function planBaseProbeEnabled(): boolean {
  return process.env.PI_ENSEMBLE_PLAN_BASE_PROBE !== "0";
}
