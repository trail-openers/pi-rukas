/** Final process facts and the settled progress frame for one spawn. */
import {
  dispatchCauseText,
  hasDispatchFailureCause,
  isEmptyDispatchResult,
  terminalFromExit,
  withDispatchOutcome,
} from "./dispatch-empty-cause.ts";
import type { RunningState } from "./progress.ts";
import { reconcileObservedCounts } from "./spawn-support.ts";
import type { DispatchResult } from "./types.ts";

export interface SpawnFinalization {
  started: boolean;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  error?: unknown;
  aborted?: boolean;
  ms: number;
}

export function finalizeSpawnResult(
  result: DispatchResult,
  runningState: RunningState,
  facts: SpawnFinalization,
): DispatchResult {
  reconcileObservedCounts(result, runningState);
  const finalized = withDispatchOutcome(
    result,
    facts.started,
    terminalFromExit(facts.exitCode, facts.signalCode),
    facts.error,
    facts.aborted === true,
    false,
  );
  runningState.done = true;
  runningState.ok = finalized.ok;
  runningState.elapsedMs = facts.ms;
  runningState.cause =
    isEmptyDispatchResult(finalized) || hasDispatchFailureCause(finalized)
      ? dispatchCauseText(finalized)
      : undefined;
  return finalized;
}
