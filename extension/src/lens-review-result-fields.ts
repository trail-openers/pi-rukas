/** Evidence fields shared by lens child retry attempts. */

import { mergeGateIntegrityEvents } from "./gate-integrity.ts";
import type { LensRunResult } from "./lens-review-types.ts";
import type { DispatchResult } from "./types.ts";

const retryEvents = new WeakMap<object, NonNullable<DispatchResult["gateIntegrityEvents"]>>();

/** Carry ref-mutation evidence across a lens child's retry attempts. */
export function accumulateLensIntegrity(result: DispatchResult, owner: object): DispatchResult {
  const events = retryEvents.get(owner) ?? [];
  const merged = mergeGateIntegrityEvents(events, result.gateIntegrityEvents);
  retryEvents.set(owner, merged);
  if (merged.length > 0) result.gateIntegrityEvents = merged;
  return result;
}

/** The per-child evidence fields retained on a successful lens result. */
export function lensReviewerResultFields(
  result: DispatchResult,
): Pick<
  LensRunResult,
  "toolUses" | "toolResults" | "boundedPartial" | "gateIntegrityEvents" | "resourceExhaustion"
> {
  return {
    toolUses: result.toolUses,
    ...(result.toolResults ? { toolResults: result.toolResults } : {}),
    ...(result.boundedPartial ? { boundedPartial: result.boundedPartial } : {}),
    ...(result.gateIntegrityEvents ? { gateIntegrityEvents: result.gateIntegrityEvents } : {}),
    ...(result.resourceExhaustion ? { resourceExhaustion: result.resourceExhaustion } : {}),
  };
}
