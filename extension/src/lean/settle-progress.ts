/** Progress ownership and cut draining for one engine settlement. */
import { traceWarn } from "../trace.ts";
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
  drainCut(call: Promise<Outcome>, graceMs: number): Promise<void>;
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
    closePending: progress.closePending,
    close: progress.close,
    drainCut: async (call, graceMs) => {
      if (state !== "direct") return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(1, graceMs * 2));
      });
      const drained = (async () => {
        try {
          await progress.close();
          if (drainHandler) await call.catch(() => undefined);
        } catch (err) {
          // The cut still has to settle; the open step remains available for resume.
          traceWarn(`lean direct cut cleanup: ${String(err)}`);
        }
      })();
      try {
        await Promise.race([drained, timeout]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
  };
}
