import type { CycleBudgetMs } from "../work-driver-deadline.ts";
import type { SeedFields } from "./run-opts.ts";
import type { LeanRun, LeanState, Outcome, Step } from "./state.ts";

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
  requiredOutputs?: ReadonlyArray<import("../required-output-types.ts").RequiredOutputItem>;
  /**
   * Save fields the step owns onto its own write-ahead entry before it decides, so a crash
   * mid-step leaves them for the re-run; the decided outcome carries them too. Throws on a
   * field `OWNER_OF_FIELD` does not give this state. Absent outside the engine.
   */
  noteProgress?: (fields: Partial<Outcome>) => void;
  /** Stop work owned by a handler when the engine cuts its wait. */
  closeProgress?: () => Promise<void> | void;
}
export type LeanHandler = (ctx: HandlerCtx) => Promise<Outcome>;

/** One handler per non-terminal state; a missing handler ends the run handed-back. */
export type LeanHandlers = Partial<Record<LeanState, LeanHandler>>;

export interface RunLeanOpts {
  repoRoot: string;
  issue: number;
  handlers: LeanHandlers;
  requiredOutputs?: ReadonlyArray<import("../required-output-types.ts").RequiredOutputItem>;
  /** Injected clock; the engine's only clock. */
  now?: () => number;
  /** Fields a brand-new run starts with; of a resumed one only `callerMerge: "never"` counts. The pair
   * `baseSha`/`baseRef` is written together or not at all — see {@link LeanBase}. */
  seed?: SeedFields;
  /** Safety net for a table that loops on a bug of its own. Never a feature. */
  maxSteps?: number;
  /**
   * The caller's whole-cycle arm as a DURATION resolved to an epoch once (`flagBudgetMs`):
   * the lean verb's `--timeout <minutes>`. `PI_ENSEMBLE_CYCLE_DEADLINE` outranks it — that
   * arm is a host's absolute word and it owns the clock — and with
   * `PI_ENSEMBLE_TIMEOUT_FLAG_PRECEDENCE=0` so does `PI_ENSEMBLE_CYCLE_BUDGET_MS`; on the
   * shipped default the explicit flag outranks the host's exported budget.
   */
  budgetMs?: CycleBudgetMs;
  /**
   * The caller's kill (`start_lean_driver`'s job signal). Once aborted, the next step boundary
   * stops the run as the deadline does — handed-back, reporting steps exempt — and a step
   * already running gets {@link KILL_ESCALATION_GRACE_MS} to answer it: past that the step is
   * cut and the run stops the same way. The signal also lets a handler stop starting work; the
   * engine still bounds the wait rather than waiting for the handler to answer.
   */
  signal?: AbortSignal;
  /**
   * The grace a running step gets once the kill has arrived, before it is cut. Injectable for
   * the reason `now` is: production reads `KILL_ESCALATION_GRACE_MS` and a case has to watch it
   * fire without waiting half a minute for it.
   */
  stepKillGraceMs?: number;
  /** Asked of a finished record, under the lock: `true` drops it and starts fresh (`lean-refusal.ts`). */
  isStale?: (run: LeanRun) => Promise<boolean>;
}
