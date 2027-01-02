/** The single done predicate for dispatch results with declared report outputs. */
import { looksLikeCompletion } from "./report-completeness.ts";
import type { DispatchResult } from "./types.ts";

/** Whether a dispatch may be reported as done, including its process outcome. */
export function dispatchReportDone(result: DispatchResult): boolean {
  const report = result.requiredOutputCheck ?? result.requiredOutputs;
  // An undeclared dispatch keeps its existing result contract, except that a
  // stale ok flag cannot hide the refusal-loop cap.
  if (report === undefined) return result.ok && result.killCause !== "refusal-loop";
  const cleanStop =
    result.stopReason === undefined ||
    result.stopReason === "stop" ||
    result.stopReason === "end_turn";
  const cleanProcess =
    result.ok &&
    !result.errorStop &&
    result.killCause === undefined &&
    (result.exitCode === undefined || result.exitCode === 0) &&
    result.textFromStderr !== true &&
    cleanStop;
  const unverified =
    report.checks?.some((row) => row.verification === "not-verified") ||
    report.verification?.some((row) => row.status === "failed");
  return (
    cleanProcess &&
    report.status === "complete" &&
    report.failed.length === 0 &&
    !unverified &&
    looksLikeCompletion(result.text)
  );
}
