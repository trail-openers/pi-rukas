/** Report-outcome classification for a dispatch with declared required outputs. */
import { requiredOutputReportIncomplete } from "./dispatch-report-done.ts";
import {
  hasExplicitRequiredOutputFailure,
  isExplicitReportCut,
  looksLikeRequiredOutputCompletion,
} from "./report-completeness.ts";
import type { DispatchResult } from "./types.ts";

/** The failure headline, or undefined when the declared report is not incomplete. */
export function requiredOutputOutcome(
  result: DispatchResult,
): { status: string; bodyPrefix: null } | undefined {
  const required = result.requiredOutputCheck ?? result.requiredOutputs;
  if (required === undefined) return undefined;
  const requiredCut =
    required.status === "truncated" ||
    isExplicitReportCut(result) ||
    (!looksLikeRequiredOutputCompletion(result.text ?? "") &&
      !hasExplicitRequiredOutputFailure(result.text ?? "") &&
      required.finalizationError === undefined);
  if (required.finalizationError !== undefined)
    return {
      status: "FAILED (required-output finalization failed)",
      bodyPrefix: null,
    };
  if (!requiredOutputReportIncomplete(required) && !requiredCut) return undefined;
  const notVerified =
    required.failed.length > 0 ||
    required.verification?.some((row) => row.status === "failed") === true ||
    required.checks?.some((row) => row.verification === "not-verified") === true;
  return {
    status: requiredCut
      ? "FAILED (report cut off; required outputs not delivered)"
      : required.reportFailed === true
        ? "FAILED (required outputs not delivered)"
        : notVerified && required.missing.length === 0 && required.empty.length === 0
          ? "FAILED (required outputs not verified)"
          : "FAILED (required outputs missing or empty)",
    bodyPrefix: null,
  };
}
