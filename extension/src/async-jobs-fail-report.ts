/** The bounded report for a dispatch job that rejected before producing a result. */
import { formatPlanChildDurationFailure } from "./plan-child-timing.ts";

export function formatFailReport(jobId: string, label: string, err: Error, cause?: string): string {
  const tail = (err.message ?? "").slice(-200);
  const report = [
    `[ensemble:async] Subagent \`${label}\` (job ${jobId}) FAILED before producing output`,
    `error tail: ${tail}`,
    ...(cause === undefined ? [] : [`cause: ${cause}`]),
    "",
    "(See /runs for any partial transcript.)",
  ].join("\n");
  return `${report}${formatPlanChildDurationFailure(err)}`;
}
