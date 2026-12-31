/**
 * lean/protected-glob-linear-switch — the ONE reader of the protected-glob matcher switch.
 * The linear segment walker is the default; only the literal `"0"` restores the regex arm.
 * Read at CALL time so smoke tests and a long-lived process can pin either arm.
 */
export function leanGlobLinearEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_GLOB_LINEAR !== "0";
}
