/** Terminal and signal record writers for the lean engine. */
import { EXIT } from "../headless/exit-code.ts";
import type { Drive, RunLeanResult } from "./engine.ts";
import { exitCodeFor } from "./machine.ts";
import type { LeanRun, LeanState, Outcome } from "./state.ts";

/** Stamp the terminal result and persist — the only place `result` is written. */
export function endRun(drive: Drive, run: LeanRun, state: LeanState, reason: string): LeanRun {
  const { stopCode: _stopCode, ...unfinished } = run;
  const done: LeanRun = {
    ...unfinished,
    state,
    result: { code: exitCodeFor(state), reason },
  };
  drive.save(done);
  return done;
}

/** Stop for a headless signal without writing a terminal verdict. */
export function stopForSignal(drive: Drive, run: LeanRun): LeanRun {
  const { result: _result, ...unfinished } = run;
  const stopped: LeanRun = {
    ...unfinished,
    state: "handed-back",
    stopCode: EXIT.interrupted,
  };
  drive.save(stopped);
  return stopped;
}

/** Remove a signal marker before a resumed drive derives a new outcome. */
export function clearStopCode(run: LeanRun): LeanRun {
  const { stopCode: _stopCode, ...resumable } = run;
  return resumable;
}

/** Attach an outcome to one step, leaving the others alone. */
export function withOutcome(run: LeanRun, key: string, outcome: Outcome, endedAt: number): LeanRun {
  return {
    ...run,
    steps: run.steps.map((s) =>
      s.key === key ? { key, state: s.state, startedAt: s.startedAt, endedAt, outcome } : s,
    ),
  };
}

/** `endRun` in the shape `runLean` returns, for a gate that stops a resumed run. */
export function ended(drive: Drive, run: LeanRun, state: LeanState, reason: string): RunLeanResult {
  const done = endRun(drive, run, state, reason);
  return { run: done, code: done.result?.code ?? exitCodeFor(state), state };
}
