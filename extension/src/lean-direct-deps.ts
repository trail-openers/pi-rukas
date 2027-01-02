import type { directVerifyDeps } from "./lean-direct-verify.ts";
import type { TicketReviewDeliveredOptions } from "./lean-ticket-review.ts";
import type { BuildDispatch, BuildExec } from "./lean/build-types.ts";
import type { ensureSpecifyWorktreeWithProvision } from "./lean/specify-tree.ts";
import type { BudgetArms } from "./lean/step-budget.ts";

/** What the run's base-commit config says about this project, as the step needs it. */
export interface DirectConfig {
  /** The project's `verify.test` runner template, quoted in the child's brief. */
  testRunner?: string;
  /** Every command the project's checks run, for what a change may not steer (`steersChecks`). */
  checkCommands?: readonly string[];
  /** The project's configured protected globs. */
  protectedPaths?: readonly string[];
  /** The project's test location, for the direct gate and attempts mode. */
  verify: { testDir?: string; testDirs?: readonly string[]; testGlob?: string };
  /** The run's `build` budget row, as the loader validated it (see `lean/config.ts`): the arms
   *  the child is bought with. */
  buildRow?: Partial<Record<"turns" | "tokens" | "minutes", number>>;
  /** `lean.direct` is `attempts`: the step is `lean-direct-attempts-step.ts`. */
  attempts?: boolean;
}

/** The step's outside calls; production wires them from the engine's own seams. */
export interface DirectStepDeps {
  dispatch: BuildDispatch;
  exec: BuildExec;
  /** Reads the run's base-commit config ONCE per visit: the runner to quote, the protected globs
   *  to hand the fold, and the project's test location for the gate and attempts mode. */
  configure: () => Promise<DirectConfig>;
  /** Builds the arms a child is bought with, from the config row `configure` returned; `share` is the part
   *  of the time to the host's deadline it may take. */
  arm: (row: DirectConfig["buildRow"], share?: number) => BudgetArms;

  /** Rounds the table has already billed (`run.counters.buildAttempts`). */
  buildAttempts: number;
  /** Puts the run's own worktree at the base (production: `ensureSpecifyWorktreeWithProvision`). */
  ensureTree: (
    o: Parameters<typeof ensureSpecifyWorktreeWithProvision>[1],
  ) => Promise<{ wt: string; linked: string[]; problem?: string }>;
  /** The cap a run may dispatch build-shaped rounds for. */
  maxBuildAttempts: number;
  /** The issue body, for the prompt's issue section. */
  issueBody?: string;
  /** The direct gate's deps; production is `directVerifyDeps()`. */
  verifyDeps?: ReturnType<typeof directVerifyDeps>;
  /** What CI says against a pushed head (`lean-direct-ci-failure.ts`), for a repair's brief. */
  ciFailure?: (head: string) => Promise<string>;
  /** One whole-change review round; older deps omit it and keep the old behaviour. */
  review?: TicketReviewDeliveredOptions["review"];
  /** Declared final-report sections for this direct developer step. */
  requiredOutputs?: ReadonlyArray<import("./required-output-types.ts").RequiredOutputItem>;
  /** The run's permission stamp, reused by a same-session required-output continuation. */
  workCycleTrust?: boolean;
}
