/**
 * Register the lean handlers on the run's handler table, and prime what a step's
 * seam can only answer synchronously.
 *
 * `command.ts` owns the command registration, the `ready` verdict and the phase-1
 * handler wiring; this file owns the two post-publish steps' wiring.
 */
import { ciDeps } from "./ci-deps.ts";
import { ciOutcome } from "./ci.ts";
import type { HandlerCtx, LeanHandlers } from "./engine.ts";
import { landOutcome } from "./land.ts";
import { publishDeps } from "./publish-deps.ts";
import { publishOutcome } from "./publish.ts";

/**
 * The `ci` and `land` entries of the handler table. `land` refuses every arrival (`lean/land.ts`).
 */
export function ciLandHandlers(): Pick<LeanHandlers, "ci" | "land"> {
  return {
    ci: (ctx: HandlerCtx) => ciOutcome(ctx, ciDeps()),
    land: () => landOutcome(),
  };
}

/**
 * Same for `publish`, so the whole post-specify spine is assembled in one place
 * and `command.ts` keeps only the steps whose deps builders it owns.
 */
export function publishHandler(headless: boolean): Pick<LeanHandlers, "publish"> {
  return { publish: (ctx: HandlerCtx) => publishOutcome(ctx, publishDeps(headless)) };
}
