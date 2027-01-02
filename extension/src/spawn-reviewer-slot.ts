/** Reviewer admission at the common spawn/tree choke point. */

import { ReviewerSlotError, reviewerSlotResult, withHostReviewerSlot } from "./lens-model-slots.ts";
import { isReviewerRole } from "./review-bounds.ts";
import type { DispatchResult, DispatchSpec } from "./types.ts";

/** Run a reviewer dispatch with its host slot before any reviewer tree is opened. */
export async function withReviewerSpawnSlot(
  spec: DispatchSpec,
  dispatch: () => Promise<DispatchResult>,
  signal?: AbortSignal,
): Promise<DispatchResult> {
  if (!isReviewerRole(spec.role)) return dispatch();
  try {
    // Outer lens/adversarial wrappers reuse this hold through hostSlotContext
    // rather than acquiring a second slot.
    return await withHostReviewerSlot(dispatch, signal);
  } catch (err) {
    if (err instanceof ReviewerSlotError) return reviewerSlotResult(spec.role, err);
    throw err;
  }
}
