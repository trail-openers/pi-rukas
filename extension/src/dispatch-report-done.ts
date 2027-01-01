/** The single done predicate for dispatch results with declared report outputs. */
import { looksLikeCompletion } from "./report-truncation.ts";
import type { DispatchResult } from "./types.ts";

export function dispatchReportDone(result: DispatchResult): boolean {
  const report = result.requiredOutputs;
  // An undeclared dispatch keeps its existing result contract.
  if (report === undefined) return result.ok;
  const cleanProcess =
    result.ok &&
    !result.errorStop &&
    result.killCause === undefined &&
    (result.exitCode === undefined || result.exitCode === 0) &&
    result.stopReason !== "length" &&
    result.stopReason !== "error" &&
    result.stopReason !== "aborted";
  return (
    cleanProcess &&
    report.status === "complete" &&
    report.failed.length === 0 &&
    looksLikeCompletion(result.text) &&
    !report.checks.some((check) => check.verification === "not-verified")
  );
}
