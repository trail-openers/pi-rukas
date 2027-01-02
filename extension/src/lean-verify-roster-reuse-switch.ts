/** Whether an equivalent roster run may answer a red full tier. Only literal `0` is off. */
export const leanVerifyRosterReuseEnabled = (): boolean =>
  process.env.PI_ENSEMBLE_LEAN_VERIFY_ROSTER_REUSE !== "0";
