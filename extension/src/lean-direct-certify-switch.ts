/**
 * lean-direct-certify-switch — the ONE reader of the lever that decides whether the direct
 * attempt's own green certifies the head it delivered. The rule it gates lives in
 * `lean-certified-head.ts`; off, only a `verify` green certifies, byte for byte as the release
 * before the direct mode certified. Only the literal `"0"` takes it off, read at CALL time.
 */

/** Whether the direct gate's green certifies the head it delivered. Only `"0"` takes it out. */
export function leanDirectCertifyEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_CERTIFY !== "0";
}
