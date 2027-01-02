/** Validation for the direct proof-review arm fields on a review outcome. */
import { loadedCertificate } from "../lean-direct-certificate.ts";
import {
  directReviewSkipLandingProblem,
  directReviewSwitchedOffProblem,
} from "../lean-direct-proof-review-switch.ts";
import type { LeanState } from "./state.ts";

/** A malformed skip marker must not disappear when a certificate is rebuilt. */
function rawReviewSwitchProblem(
  oc: Record<string, unknown>,
  state: LeanState | undefined,
): string | undefined {
  if (
    state !== "review" ||
    typeof oc.directCertificate !== "object" ||
    oc.directCertificate === null ||
    Array.isArray(oc.directCertificate)
  )
    return undefined;
  const rawReview = (oc.directCertificate as Record<string, unknown>).review;
  if (typeof rawReview !== "object" || rawReview === null || Array.isArray(rawReview))
    return undefined;
  const switchedOff = (rawReview as Record<string, unknown>).switchedOff;
  if (switchedOff !== undefined && typeof switchedOff !== "boolean")
    return "outcome directCertificate.review.switchedOff must be a boolean";
  if (switchedOff === true && oc.directReviewSwitchedOff === undefined)
    return "outcome review.switchedOff requires directReviewSwitchedOff";
  return undefined;
}

/** Why the review-switch fields are inconsistent with the outcome or its certificate. */
export function reviewSwitchOutcomeProblem(
  oc: Record<string, unknown>,
  state: LeanState | undefined,
  progress = false,
): string | undefined {
  if (oc.directReviewSwitchedOff !== undefined) {
    const problem = directReviewSwitchedOffProblem(oc.directReviewSwitchedOff);
    if (problem !== undefined) return problem;
    if (oc.kind !== "done" && oc.kind !== "error" && !(progress && oc.kind === "progress"))
      return "outcome directReviewSwitchedOff is carried only by a review record";
    if (oc.kind === "done") {
      const certificate = loadedCertificate(oc.directCertificate);
      if (
        certificate === undefined ||
        certificate.review.switchedOff !== true ||
        !certificate.causes.includes("review-switched-off")
      )
        return "outcome directReviewSwitchedOff requires the matching switched-off certificate";
    }
  }
  if (oc.directReviewSkipLanding !== undefined) {
    const problem = directReviewSkipLandingProblem(oc.directReviewSkipLanding);
    if (problem !== undefined) return problem;
    if (oc.directReviewSwitchedOff === undefined)
      return "outcome directReviewSkipLanding requires directReviewSwitchedOff";
    if (oc.kind !== "done" && oc.kind !== "error" && !(progress && oc.kind === "progress"))
      return "outcome directReviewSkipLanding is carried only by a review record";
  }
  return rawReviewSwitchProblem(oc, state);
}
