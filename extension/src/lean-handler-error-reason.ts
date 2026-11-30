/**
 * The reason the lean engine stamps on a run whose step handler threw. One spelling, read by the engine's
 * run stamp and by the `review` error outcome's `reason` (#2745), so the step record and the stamp agree.
 * Lives outside `src/lean` to keep that directory under its line cap.
 */
export const handlerErrorReason = (state: string, message: unknown): string =>
  `handler error at ${state}: ${String(message ?? "")}`;
