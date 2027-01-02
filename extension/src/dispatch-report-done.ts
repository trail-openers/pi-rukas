/** The single done predicate for dispatch results with declared report outputs. */
import { looksLikeRequiredOutputCompletion } from "./report-completeness.ts";
import type { DispatchResult } from "./types.ts";

/** Whether the declared-item evidence is complete and internally consistent. */
export function requiredOutputReportIncomplete(
  report: NonNullable<DispatchResult["requiredOutputCheck"]>,
): boolean {
  const rows = report.checks;
  return (
    report.status !== "complete" ||
    report.missing.length > 0 ||
    report.empty.length > 0 ||
    report.failed.length > 0 ||
    report.reportFailed === true ||
    report.finalizationError !== undefined ||
    rows === undefined ||
    rows.length === 0 ||
    rows.some((row) => row.section !== "present" || row.verification === "not-verified") ||
    report.present.length !== rows.filter((row) => row.section === "present").length ||
    report.verification?.some((row) => row.status === "failed") === true
  );
}

/** Whether a dispatch may be reported as done, including its process outcome. */
export function dispatchReportDone(result: DispatchResult): boolean {
  const report = result.requiredOutputCheck ?? result.requiredOutputs;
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
  return (
    cleanProcess &&
    !requiredOutputReportIncomplete(report) &&
    looksLikeRequiredOutputCompletion(result.text)
  );
}
