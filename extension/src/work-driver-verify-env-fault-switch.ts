/**
 * work-driver-verify-env-fault-switch — #2679: the ONE reader of the lever
 * that decides whether the consolidated verify names an environment fault.
 *
 * The rule it gates lives in `work-driver-verify-env-fault.ts` (the reading)
 * and in `work-driver-consolidated-verify-report.ts` / `work-driver-verify-
 * develop-helpers.ts` (the arm that renders and routes it). On, a consolidated
 * run whose every collected module died on the same import error — and whose
 * stream named no test row — is reported as an environment fault and capped
 * `verify-env:<step>`. Off, the run is classified exactly as it was before
 * #2679: the classifier reads the stream, finds no assertion, and the handoff
 * prints the sentinel.
 *
 * Only the literal `"0"` takes it off, read at CALL time — the same rule every
 * other `PI_ENSEMBLE_*` kill-switch answers, so a misspelled disable (`false`,
 * `off`, a padded ` 0 `) can never read as a deliberate one. The off arm is
 * byte-identical to the base: the resolved command, the counted executor's
 * `{cwd, env}` pair for BOTH runs of the gate, and every failure/reason string
 * (`test-verify-env-fault-switch.ts` pins all four against goldens captured
 * from the pre-change commit).
 */
export const VERIFY_ENV_FAULT_ENV = "PI_ENSEMBLE_VERIFY_ENV_FAULT";

/** True when the environment-fault arm is in effect. Read at call time. */
export function verifyEnvFaultEnabled(): boolean {
  return process.env[VERIFY_ENV_FAULT_ENV] !== "0";
}
