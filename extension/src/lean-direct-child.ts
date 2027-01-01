import {
  dispatchResultForError,
  isNoChildFailure,
  noChildStartedResult,
} from "./dispatch-empty-cause.ts";
import type { DirectCtx } from "./lean-direct-types.ts";

/** Build the durable refusal row for a direct child that never produced an answer. */
export function directChildRefusal(error: unknown, ctx: DirectCtx, childStartedAt: number) {
  return (
    dispatchResultForError(error) ??
    (isNoChildFailure(error)
      ? noChildStartedResult(
          "developer",
          error,
          Date.now() - childStartedAt,
          ctx.signal?.aborted === true,
        )
      : undefined)
  );
}
