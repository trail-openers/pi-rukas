/**
 * workflow-state-update — the state constructors and mutators for the
 * driver's WorkState: `initialState` (fresh cycle), `appendEvent`
 * (log append + caller-side pipelineState patch, no persist) and
 * `detectInconsistencies` (resume-time coherence check).
 *
 * Split out of `workflow-state-schema.ts` for module-size hygiene
 * (AGENTS.md §12): the schema file holds the type definitions and the
 * step table; this file holds the functions that operate on state.
 * Both re-export the shared types from the schema so existing imports
 * of `workflow-state.ts` keep working unchanged.
 */

import { readBuildInfo } from "./build-info.ts";
import type { WorkEvent } from "./workflow-state-events.ts";
import { WORK_STATE_SCHEMA_VERSION, type WorkState } from "./workflow-state-schema.ts";

/**
 * Build an initial state for a fresh /work cycle. Caller must `writeState`
 * to persist.
 */
export function initialState(issue: number, now: number = Date.now()): WorkState {
  return {
    schemaVersion: WORK_STATE_SCHEMA_VERSION,
    resumable: false,
    issue,
    startedAt: now,
    updatedAt: now,
    build: readBuildInfo(),
    pipelineState: {
      currentStep: "explore",
      inFlightJobIds: [],
      worktrees: {},
      reviewRound: 0,
      ciRetryCount: 0,
      plumbReports: [],
      status: "running",
    },
    eventLog: [],
  };
}

/**
 * Append an event (and patch pipelineState on the caller's side) in one
 * atomic state update. Does NOT persist — callers `await writeState(...)`
 * after batching their event(s) + pipelineState mutation; persisting
 * between events would expose intermediate states to a concurrent reader.
 */
export function appendEvent(state: WorkState, ...events: WorkEvent[]): WorkState {
  return {
    ...state,
    eventLog: [...state.eventLog, ...events],
  };
}
