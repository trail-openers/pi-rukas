import { reportErroredReview } from "./lean-errored-review-report.ts";
import { handoffReportBoundMs, runHandbackReport } from "./lean/engine-report.ts";
import type { ReportRequest } from "./lean/engine-report.ts";
import type { LeanRun, LeanState } from "./lean/state.ts";
import { VERIFY_DEADLINE_BOUND_REASON } from "./verify-deadline-bound.ts";

/**
 * The reason the lean engine stamps on a run whose step handler threw. One spelling, read by the engine's
 * run stamp and by the `review` error outcome's `reason` (#2745), so the step record and the stamp agree.
 * Lives outside `src/lean` to keep that directory under its line cap.
 */
export const handlerErrorReason = (state: string, message: unknown): string =>
  `handler error at ${state}: ${String(message ?? "")}`;

type DeadlineReportWriters = Pick<
  ReportRequest,
  "repoRoot" | "issue" | "keyFor" | "attach" | "finish" | "now"
> & { handler: ReportRequest["handler"] | undefined };

/** Run the reporting step for a marked verify deadline error, within its own shipped bound. */
export async function reportHandlerError(
  writers: DeadlineReportWriters,
  run: LeanRun,
  stoppedAt: LeanState,
  message?: string,
): Promise<LeanRun | undefined> {
  if (message?.startsWith(VERIFY_DEADLINE_BOUND_REASON) === true)
    return await report(writers, run, stoppedAt, writers.now, message);
  if (stoppedAt === "review")
    return await reportErroredReview(run, handlerErrorReason(stoppedAt, message), writers);
  return undefined;
}

export async function report(
  writers: DeadlineReportWriters,
  run: LeanRun,
  stoppedAt: LeanState,
  now: () => number,
  message?: string,
): Promise<LeanRun | undefined> {
  if (writers.handler === undefined || !message?.startsWith(VERIFY_DEADLINE_BOUND_REASON))
    return undefined;
  return await runHandbackReport({
    ...writers,
    handler: writers.handler,
    run,
    stoppedAt,
    cause: "cycle deadline reached",
    now,
    boundMs: handoffReportBoundMs(),
  });
}
