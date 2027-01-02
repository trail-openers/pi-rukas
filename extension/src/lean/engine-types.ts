import type { LeanRun, Outcome, Step } from "./state.ts";

/** Everything a handler may look at. Nothing more — handlers take their args from here. */
export interface HandlerCtx {
  repoRoot: string;
  issue: number;
  /**
   * The log as of BEFORE this step ran, so a handler can read what earlier steps decided. It
   * survives a crash. Handlers must not mutate it.
   */
  run: LeanRun;
  /** The same array as `run.steps`, named for the reporting handlers that take it under this name. */
  steps: Step[];
  /** The step being executed, already written ahead with its startedAt. */
  stepKey: string;
  /** The injected clock. The only way a handler sees time. */
  now: () => number;
  /** The caller's kill signal, so a handler can stop starting work after the engine cuts it off. */
  signal?: AbortSignal;
  /** Required final-report labels supplied to this run's direct developer step. */
  requiredOutputs?: readonly import("../required-output-types.ts").RequiredOutputItem[];
  /**
   * Save fields the step owns onto its own write-ahead entry before it decides, so a crash
   * mid-step leaves them for the re-run; the decided outcome carries them too. Throws on a
   * field `OWNER_OF_FIELD` does not give this state. Absent outside the engine.
   */
  noteProgress?: (fields: Partial<Outcome>) => void;
  /** Stop work owned by a handler when the engine cuts its wait. */
  closeProgress?: () => Promise<void> | void;
}
