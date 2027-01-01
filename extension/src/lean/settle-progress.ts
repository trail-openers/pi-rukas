/** Progress ownership and cut draining for one engine settlement. */
import { createStepProgress } from "./progress-record.ts";
import { progressProblem } from "./state-outcome.ts";
import { type LeanRun, type LeanState, LeanStateError, type Outcome } from "./state.ts";

export interface SettlementProgress {
  readonly current: LeanRun;
  noteProgress(fields: Partial<Outcome>): void;
  registerProgressClose(
    close: () => void | Promise<void>,
    options?: { drainHandler?: boolean },
  ): void;
  closePending(): void;
  close(): Promise<void>;
  drainCut(call: Promise<Outcome>): Promise<void>;
}

/** Keep the engine's settlement routing small while progress writes stay with their step. */
export function createSettlementProgress(
  initial: LeanRun,
  key: string,
  state: LeanState,
  now: () => number,
  save: (run: LeanRun) => void,
): SettlementProgress {
  const progress = createStepProgress(initial, key, state, now, save);
  let drainHandler = false;
  const noteProgress = (fields: Partial<Outcome>): void => {
    const problem = progressProblem(fields, state);
    if (problem !== undefined) throw new LeanStateError(`${key}: ${problem}`);
    progress.noteProgress(fields);
  };
  const registerProgressClose = (
    close: () => void | Promise<void>,
    options?: { drainHandler?: boolean },
  ): void => {
    drainHandler ||= options?.drainHandler === true;
    progress.registerProgressClose(close);
  };
  return {
    get current() {
      return progress.current;
    },
    noteProgress,
    registerProgressClose,
    closePending: () => progress.closePending(),
    close: () => progress.close(),
    drainCut: async (call) => {
      if (state !== "direct" || !drainHandler) return;
      // The direct dispatcher races its children against this close. Once cleanup has run, let the
      // handler unwind before the terminal record and lock release can overtake it.
      try {
        await progress.close();
      } finally {
        await call.catch(() => undefined);
      }
    },
  };
}
