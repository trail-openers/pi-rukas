/**
 * lean-direct-proof-review-switch — the one reader of the direct proof review's skip arm.
 *
 * The variable belongs to the engine process, not to the repository or a child. It is read once
 * when `directProofReview` starts; the returned record is then carried on the review outcome so a
 * resume reads the arm from the record rather than from a changed environment.
 */
import type { Outcome } from "./lean/state.ts";

/** The new lever name. The retired `PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW` is deliberately unused. */
export const DIRECT_REVIEW_SKIP_ENV = "PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP";

/** The arm identity persisted on a skipped review's outcome. */
export interface DirectReviewSwitchRecord {
  name: string;
  value: string;
}

/** Read the engine's environment once, unless the step already saved its arm. Only `1` skips. */
export function directProofReviewSkip(
  saved?: DirectReviewSwitchRecord,
): DirectReviewSwitchRecord | undefined {
  if (saved !== undefined) return saved;
  const value = process.env.PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP;
  return value === "1" ? { name: DIRECT_REVIEW_SKIP_ENV, value } : undefined;
}

/** The disclosure shared by the outcome, handback and PR comment. */
export function proofReviewSkipDisclosure(arm: DirectReviewSwitchRecord): string {
  return `proof review was switched off by ${arm.name}=${arm.value} (review-switched-off); skipped: no reviewer or checks ran`;
}

/** The done outcome of a skipped review. It is not a completed review. */
export function skippedProofReview(arm: DirectReviewSwitchRecord): Outcome {
  return {
    kind: "done",
    reason: `${proofReviewSkipDisclosure(arm)}; this is not a completed review`,
    directReviewSwitchedOff: arm,
  };
}

/** Why an outcome-carried arm record is not the one the review step can write. */
export function directReviewSwitchedOffProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome directReviewSwitchedOff must be an object";
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).sort().join(",") !== "name,value" ||
    record.name !== DIRECT_REVIEW_SKIP_ENV ||
    record.value !== "1"
  )
    return `outcome directReviewSwitchedOff must name ${DIRECT_REVIEW_SKIP_ENV} with value "1"`;
  return undefined;
}

/** Rebuild a validated arm record without carrying any other keys. */
export function directReviewSwitchedOffField(value: unknown): {
  directReviewSwitchedOff?: DirectReviewSwitchRecord;
} {
  if (directReviewSwitchedOffProblem(value) !== undefined) return {};
  const record = value as DirectReviewSwitchRecord;
  return { directReviewSwitchedOff: { name: record.name, value: record.value } };
}
