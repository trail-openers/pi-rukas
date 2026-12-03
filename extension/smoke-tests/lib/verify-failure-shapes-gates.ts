/**
 * #1762 — the corrective-round gate fixtures shared by the failure-shape suite.
 *
 * Split out of `test-verify-failure-shapes-g-1762.ts` (AGENTS.md §12 file-size
 * limit): the same two gate shapes — one worktree that failed on its own, and a
 * consolidated-only run — are handed to `decideCorrectiveRound` from three files,
 * and a fixture re-typed per file is a fixture that can quietly stop matching the
 * one the others use. Not a test: no assertions here, so the offline loop never
 * runs it alone.
 */

import type {
  CorrectiveGateView,
} from "../src/work-driver-corrective-decide.ts";
import type { WorkEvent } from "../src/workflow-state.ts";
import { CMD } from "./verify-failure-shapes-fixtures.ts";

/** The empty event log every case here passes: no run history to attribute to. */
export const NO_EVENTS: WorkEvent[] = [];

/** A per-worktree gate whose one record carries `text`, for worktree `cwd`. */
export function perWtGate(cwd: string, text: string): CorrectiveGateView {
  return {
    ok: false,
    failures: [text],
    verifyRun: { status: "ran", command: CMD, failures: [text], perWorktree: [{ cwd, text }] },
  };
}

/** A consolidated-only gate (no worktree failed on its own). */
export function consolidatedGate(raw: string): CorrectiveGateView {
  const failure = "consolidated verify failed";
  return {
    ok: false,
    failures: [failure],
    verifyRun: {
      status: "ran",
      command: CMD,
      failures: [failure],
      perWorktree: [],
      consolidatedRaw: raw,
    },
  };
}
