/**
 * work-driver-resume — the resume switch, read by the headless result to
 * decide whether a parked cycle may be picked up again.
 */

/** Resume is on unless the operator turned it off (`PI_ENSEMBLE_RESUME=0` or `=false`). */
export function resumeEnabled(): boolean {
  const v = process.env.PI_ENSEMBLE_RESUME;
  return v !== "0" && v !== "false";
}
