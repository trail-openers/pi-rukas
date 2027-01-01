/**
 * headless/exit-code — the exit code of a headless run, derived from the state
 * file (headless S4, #1024). The state file is the authority; the process
 * never reports a status it did not read back.
 *
 *   0  merged (or completed with nothing to merge)
 *  10  handoff for any cap other than the clarification caps, or awaiting-human-merge
 *  20  merge-audit could not establish one or more facts or report, or an abort
 *  21  interrupted by a signal
 *  11  handoff whose cap is intent-park or explore-needs-clarification
 *  12  `plan` turns only (#1471): a drafted plan waits for a confirm
 *  30  the driver threw, or interrupted by the runner's own --timeout
 *  40  refused to start (claimed by a live cycle, needs-human-attention without
 *      --restart, bad arguments, an unknown flag such as --merge)
 *  41  `plan` turns only (#1471): the session to resume no longer exists
 *
 * A grouped run exits with the highest per-issue code. The JSON result carries
 * every issue regardless.
 */

import type { WorkEvent, WorkState } from "../workflow-state.ts";

/** Version of the exit-code contract. Bump on any change to the code values or their meanings.
 * v3: 20 (`unchecked`) joins the published set for merge-audit.
 * v4: signal abort/interrupt names join the shared table for the lean verbs.
 */
export const EXIT_CODE_VERSION = 4 as const;

export const EXIT = {
  merged: 0,
  handoff: 10,
  unchecked: 20,
  aborted: 20,
  interrupted: 21,
  clarification: 11,
  crash: 30,
  refused: 40,
  /** `plan` turns only (#1471): a drafted plan waits for the operator's confirm. */
  shown: 12,
  /** `plan` turns only (#1471): the session to resume no longer exists. */
  lost: 41,
} as const;

/** The most recent event of `kind` in the state's log, if any. */
export function lastEvent<K extends WorkEvent["kind"]>(
  state: WorkState,
  kind: K,
): Extract<WorkEvent, { kind: K }> | undefined {
  for (let i = state.eventLog.length - 1; i >= 0; i--) {
    const e = state.eventLog[i];
    if (e?.kind === kind) return e as Extract<WorkEvent, { kind: K }>;
  }
  return undefined;
}
