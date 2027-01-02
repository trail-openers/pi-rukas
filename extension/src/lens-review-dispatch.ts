/** Per-lens dispatch admission and blocked-row shaping. */

import { ReviewerSlotError, withLensModelSlot } from "./lens-model-slots.ts";
import type { LensRunResult } from "./lens-review-types.ts";
import type { RosterEntry } from "./lens-roster.ts";

function reviewerSlotBlockedRow(lens: RosterEntry, error: ReviewerSlotError): LensRunResult {
  return {
    lens: lens.name,
    ok: false,
    ms: 0,
    startMs: Date.now(),
    findings: [],
    attempts: 0,
    blocked: true,
    parseError: error.message,
    ...(error.reason === "capacity" ? { resourceExhaustion: { temp: true, memory: true } } : {}),
  };
}

/** Run one lens with its host/model slots, or retain a blocked review row. */
export async function withLensReviewSlot(
  lens: RosterEntry,
  fn: () => Promise<LensRunResult>,
  signal?: AbortSignal,
): Promise<LensRunResult> {
  try {
    return await withLensModelSlot(lens.name, fn, signal);
  } catch (err) {
    if (err instanceof ReviewerSlotError) return reviewerSlotBlockedRow(lens, err);
    throw err;
  }
}
