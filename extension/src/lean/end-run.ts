/** Terminal result stamping, kept beside the engine's step loop without growing that loop. */
import {
  withUnprovenDisclosure,
  withheldReport,
  withoutUnprovenDisclosure,
} from "../lean-direct-unproven-log.ts";
import type { Drive } from "./engine.ts";
import { exitCodeFor } from "./machine.ts";
import type { LeanRun, LeanState } from "./state.ts";

/** Stamp the terminal result and persist — the only place `result` is written. */
export function endRun(drive: Drive, run: LeanRun, state: LeanState, reason: string): LeanRun {
  const disclosed =
    withheldReport(run.steps) === undefined
      ? withUnprovenDisclosure(reason, run.steps)
      : withoutUnprovenDisclosure(reason);
  const done: LeanRun = {
    ...run,
    state,
    result: { code: exitCodeFor(state), reason: disclosed },
  };
  drive.save(done);
  return done;
}
