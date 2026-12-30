/**
 * plan-filing-authorization — the reviewed-digest gate shared by every filing path.
 *
 * A digest is only an authorization when it has the shape emitted by
 * reviewedDigestOf. The explicit environment override is the legacy escape hatch;
 * it is kept here so the driver, Phase 5 and kept-spec recovery cannot disagree.
 */
import type { FilingFailure } from "./plan-filing.ts";

const REVIEWED_DIGEST_RE = /^[0-9a-f]{16}$/;

/** Whether a value has the shape of a digest, rather than merely being defined. */
export function reviewedDigestIsWellFormed(digest: string | undefined): boolean {
  return digest !== undefined && REVIEWED_DIGEST_RE.test(digest);
}

/** The explicit legacy-filing escape hatch. */
export function unreviewedFilingAllowed(): boolean {
  return process.env.PI_ENSEMBLE_PLAN_ALLOW_UNREVIEWED === "1";
}

/** A filing needs a well-formed reviewed digest unless the operator opted out. */
export function filingDigestAuthorized(digest: string | undefined): boolean {
  return unreviewedFilingAllowed() || reviewedDigestIsWellFormed(digest);
}

/** The common operator-facing refusal for a filing without reviewed bytes. */
export function unreviewedFilingFailure(): FilingFailure {
  return {
    reason: "unreviewed",
    detail:
      "filing requires a reviewedDigest from a dry run; call start_plan_driver with dryRun: true, show the spec to the operator, then confirm with the reviewedDigest (set PI_ENSEMBLE_PLAN_ALLOW_UNREVIEWED=1 to override)",
  };
}
