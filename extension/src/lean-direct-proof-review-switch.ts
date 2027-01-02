/**
 * lean-direct-proof-review-switch — the engine-process switch for the direct proof-review
 * measurement arm. `PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP=0` skips the review; every other value,
 * including an unset variable, runs it. The read happens once at review start and the arm is then
 * carried by the review step's durable record, so a resume never consults the environment again.
 */

/** The new lever name. The retired `PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW` is deliberately unused. */
export const DIRECT_REVIEW_SKIP_ENV = "PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP" as const;
/** A separate opt-in for landing a switch-skipped head; it never authorizes one by itself. */
export const DIRECT_REVIEW_SKIP_LAND_ENV = "PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP_LAND" as const;

/** The arm identity persisted on a skipped review's outcome. */
export interface DirectReviewSwitchedOff {
  name: typeof DIRECT_REVIEW_SKIP_ENV;
  value: "0";
}

/** The separate landing opt-in and the operator decision recorded with it. */
export interface DirectReviewSkipLanding {
  name: typeof DIRECT_REVIEW_SKIP_LAND_ENV;
  value: "1";
  operatorDecision: "allowed";
}

/** The result of the one environment read at review start. `enabled` means the review runs. */
export interface DirectProofReviewSwitch {
  name: typeof DIRECT_REVIEW_SKIP_ENV;
  value: string | undefined;
  enabled: boolean;
}

/** Read the engine's own environment once, unless the step already saved its arm. */
export function readDirectProofReviewSwitch(
  saved?: DirectReviewSwitchedOff,
): DirectProofReviewSwitch {
  if (saved !== undefined) return { name: saved.name, value: saved.value, enabled: false };
  const value = process.env.PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP;
  return { name: DIRECT_REVIEW_SKIP_ENV, value, enabled: value !== "0" };
}

/** The skipped arm, or `undefined` when the ordinary review runs. */
export function directProofReviewSkip(
  saved?: DirectReviewSwitchedOff,
): DirectReviewSwitchedOff | undefined {
  const read = readDirectProofReviewSwitch(saved);
  return read.enabled ? undefined : { name: DIRECT_REVIEW_SKIP_ENV, value: "0" };
}

/** Whether the direct proof review runs. Default on; only the literal `0` skips it. */
export function leanDirectProofReviewEnabled(): boolean {
  return readDirectProofReviewSwitch().enabled;
}

/** Whether the measurement arm selects a skip. Default off. */
export function leanDirectReviewSkipEnabled(): boolean {
  return !readDirectProofReviewSwitch().enabled;
}

/** Whether the separate skipped-review landing opt-in is set in the engine process. */
export function leanDirectReviewSkipLandingEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP_LAND === "1";
}

/** Why a value is not the one arm identity the review step can record. */
export function directReviewSwitchedOffProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome directReviewSwitchedOff must be an object";
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).sort().join(",") !== "name,value" ||
    record.name !== DIRECT_REVIEW_SKIP_ENV ||
    record.value !== "0"
  )
    return `outcome directReviewSwitchedOff must record ${DIRECT_REVIEW_SKIP_ENV}=0`;
  return undefined;
}

/** Rebuild a validated arm without carrying unvalidated keys. */
export function directReviewSwitchedOffField(value: unknown): {
  directReviewSwitchedOff?: DirectReviewSwitchedOff;
} {
  if (directReviewSwitchedOffProblem(value) !== undefined) return {};
  const record = value as DirectReviewSwitchedOff;
  return { directReviewSwitchedOff: { name: record.name, value: "0" } };
}

/** Why a value is not a recorded skipped-review landing decision. */
export function directReviewSkipLandingProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome directReviewSkipLanding must be an object";
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).sort().join(",") !== "name,operatorDecision,value" ||
    record.name !== DIRECT_REVIEW_SKIP_LAND_ENV ||
    record.value !== "1" ||
    record.operatorDecision !== "allowed"
  )
    return `outcome directReviewSkipLanding must record ${DIRECT_REVIEW_SKIP_LAND_ENV}=1 and operatorDecision=allowed`;
  return undefined;
}

/** Rebuild the landing decision without carrying unvalidated keys. */
export function directReviewSkipLandingField(value: unknown): {
  directReviewSkipLanding?: DirectReviewSkipLanding;
} {
  if (directReviewSkipLandingProblem(value) !== undefined) return {};
  const record = value as DirectReviewSkipLanding;
  return {
    directReviewSkipLanding: {
      name: record.name,
      value: "1",
      operatorDecision: "allowed",
    },
  };
}

/** The fixed, safe disclosure shared by the outcome, handback and PR comment. */
export function directReviewSkipDisclosure(arm: DirectReviewSwitchedOff): string {
  return `direct proof review skipped by ${arm.name}=${arm.value} (review-switched-off); no reviewer judged the head`;
}

/** The PR disclosure also names the trust boundary and the separate landing requirements. */
export function directReviewSkipPrDisclosure(arm: DirectReviewSwitchedOff): string {
  return `${directReviewSkipDisclosure(arm)}. Only the lean engine's own process environment (the host that starts work-lean) can set it; project commands, proof checks and spawned helper children cannot inherit it, and no child process can inherit or flip the engine's switch for a later run. Landing requires PI_ENSEMBLE_LEAN_DIRECT_LAND=1, the separate ${DIRECT_REVIEW_SKIP_LAND_ENV}=1 opt-in, and a recorded operator decision of --merge allowed; every other certificate, CI and merge gate still applies.`;
}
