/**
 * lean-direct-wiring — the `direct` step's row in the engine's handler table, and its seed stamp.
 *
 * `lean/command.ts` and `lean/engine.ts` sit under the lean size cap and the step's real body already
 * lives outside them (`lean-direct-handler.ts`). This module holds the step's handler-table entry, so the
 * capped tree keeps only the table entry it must own.
 */
import { directDeps, directOutcome } from "./lean-direct-handler.ts";
import type { LeanHandlers } from "./lean/engine.ts";

/** The one `direct` entry of the handler table, in the shape `command.ts` writes its rows. */
export function directHandlerEntry(
  headless: boolean,
  repoRoot: string,
  issue: number,
): LeanHandlers["direct"] {
  return (ctx) => directOutcome(ctx, directDeps(headless, repoRoot, issue, ctx));
}
