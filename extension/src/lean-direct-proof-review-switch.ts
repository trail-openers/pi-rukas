/**
 * lean-direct-proof-review-switch — the ONE reader of the direct proof-review measurement arm.
 * `PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP=1` skips the review; every other value, including an unset
 * variable, runs it. The reader is called once at the start of the review step, and the resulting
 * name/value is persisted on that step's outcome rather than read again on a resume.
 */

export const DIRECT_REVIEW_SKIP_ENV = "PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP" as const;
/** The separate opt-in for landing a switch-skipped head. */
export const DIRECT_REVIEW_SKIP_LAND_ENV = "PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP_LAND" as const;

/** The arm identity written to a skipped review's outcome. */
export interface DirectReviewSwitchedOff {
  name: typeof DIRECT_REVIEW_SKIP_ENV;
  value: "1";
}

export interface DirectProofReviewSwitch {
  name: typeof DIRECT_REVIEW_SKIP_ENV;
  value: string | undefined;
  enabled: boolean;
}

/** The separately named landing opt-in and the operator decision recorded with it. */
export interface DirectReviewSkipLanding {
  name: typeof DIRECT_REVIEW_SKIP_LAND_ENV;
  value: "1";
  operatorDecision: "allowed";
}

/** Why a value is not the one arm identity the review step can record. */
export function directReviewSwitchedOffProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome directReviewSwitchedOff must be an object";
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== 2 ||
    record.name !== DIRECT_REVIEW_SKIP_ENV ||
    record.value !== "1"
  )
    return `outcome directReviewSwitchedOff must record ${DIRECT_REVIEW_SKIP_ENV}=1`;
  return undefined;
}

/** Rebuild the arm without carrying unvalidated keys. */
export function directReviewSwitchedOffField(value: unknown): {
  directReviewSwitchedOff?: DirectReviewSwitchedOff;
} {
  if (directReviewSwitchedOffProblem(value) !== undefined) return {};
  const record = value as DirectReviewSwitchedOff;
  return { directReviewSwitchedOff: { name: record.name, value: "1" } };
}

/** Why a value is not a recorded skipped-review landing decision. */
export function directReviewSkipLandingProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome directReviewSkipLanding must be an object";
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).length !== 3 ||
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

/** Whether the separate skipped-review landing opt-in is set in the engine process. */
export function leanDirectReviewSkipLandingEnabled(): boolean {
  return process.env[DIRECT_REVIEW_SKIP_LAND_ENV] === "1";
}

/** Read the engine process's environment once. No repository configuration participates. */
export function readDirectProofReviewSwitch(): DirectProofReviewSwitch {
  const value = process.env.PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP;
  return { name: DIRECT_REVIEW_SKIP_ENV, value, enabled: value !== "1" };
}

/** Whether the direct proof review runs. Default on; only the literal `1` skips it. */
export function leanDirectProofReviewEnabled(): boolean {
  return readDirectProofReviewSwitch().enabled;
}

/** Whether the skip arm is selected. Default off; only the literal `1` selects it. */
export function leanDirectReviewSkipEnabled(): boolean {
  return !readDirectProofReviewSwitch().enabled;
}

/** The fixed, safe disclosure shared by the reason, PR comment and host-facing text. */
export function directReviewSkipDisclosure(arm: DirectReviewSwitchedOff): string {
  return `direct proof review skipped by ${arm.name}=${arm.value}; the review was not completed`;
}

/** The PR disclosure also names the trust boundary and the separate landing opt-in. */
export function directReviewSkipPrDisclosure(arm: DirectReviewSwitchedOff): string {
  return `${directReviewSkipDisclosure(arm)} Only the lean engine's own process environment (the host that starts work-lean) can set it; project commands, proof checks and spawned helper children cannot inherit it, and no child processes can change the engine process's recorded arm for a later run. Landing requires PI_ENSEMBLE_LEAN_DIRECT_LAND=1, the separate ${DIRECT_REVIEW_SKIP_LAND_ENV}=1 opt-in, and a recorded operator decision of --merge allowed; every other certificate, CI and merge gate still applies.`;
}
