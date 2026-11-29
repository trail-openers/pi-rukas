/**
 * lean-direct-wiring — the `direct` step's row in the engine's handler table, and its seed stamp.
 *
 * `lean/command.ts` and `lean/engine.ts` sit under the lean size cap and the step's real body already
 * lives outside them (`lean-direct-handler.ts`). This module holds the two pieces of wiring the step
 * needs — the handler-table entry and the creation-time switch readings — so the capped tree keeps only
 * the table entry and the state members it must own.
 */
import { leanDirectFirstEnabled } from "./lean-direct-first-switch.ts";
import { directDeps, directOutcome } from "./lean-direct-handler.ts";
import { leanOracleRepairEnabled } from "./lean-oracle-repair-switch.ts";
import type { LeanHandlers } from "./lean/engine.ts";
import type { LeanRun } from "./lean/state.ts";

/** The one `direct` entry of the handler table, in the shape `command.ts` writes its rows. */
export function directHandlerEntry(
  headless: boolean,
  repoRoot: string,
  issue: number,
): LeanHandlers["direct"] {
  return (ctx) => directOutcome(ctx, directDeps(headless, repoRoot, issue, ctx));
}

/** The two creation-time switch readings a brand-new run is stamped with. A resume ignores them. */
export function directStamps(): Pick<LeanRun, "oracleRepair" | "directFirst"> {
  return { oracleRepair: leanOracleRepairEnabled(), directFirst: leanDirectFirstEnabled() };
}
