/** The one reader of `PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND`; only literal `0` is off. */
export const leanVerifyDeadlineBoundEnabled = (): boolean =>
  process.env.PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND !== "0";
