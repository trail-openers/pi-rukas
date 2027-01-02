import type { AttemptsRecord } from "./lean-direct-attempts.ts";
import type { DirectFellCause } from "./lean-direct-fell-cause.ts";
import type { DirectVerify } from "./lean-direct-verify.ts";
import type { TicketReviewRecord } from "./lean-ticket-review.ts";
import type { BuildExec } from "./lean/build-types.ts";
import type { DispatchUsageRow } from "./lean/step-budget.ts";
import type { RequiredOutputCheck, RequiredOutputItem } from "./required-output-types.ts";

/** The slice of the engine's handler context this step reads: the run, the repo and git. */
export interface DirectCtx {
  repoRoot: string;
  issue: number;
  exec: BuildExec;
  /** `run.branch` is the DERIVED branch — `specifyBranch(ctx.run.branch, issue)`, which the handler
   *  derives once (`lean-direct-handler.ts`) exactly as every sibling step derives it. The fold
   *  reads THIS, never the raw record field: `resetWorktreeToBase` reads an empty branch as "own no
   *  branch" and checks out detached, so a raw read would drop the attempt's commit on a HEAD no
   *  later step can name. */
  run: {
    branch: string;
    baseSha: string;
    /** The host deadline, or `undefined`; it clamps the head's gate (`lean-direct-gate-wall.ts`). */
    deadlineMs: number | undefined;
    /** The tree holds the work of a visit that never answered. */
    resumed?: boolean;
    /** The run is unprepared: its gate only compares the project's tests (`lean-unprepared.ts`). */
    notConfigured?: boolean;
    /** The run's explicit final-report declaration. */
    requiredOutputs?: readonly RequiredOutputItem[];
  };
  /** The run's clock, the deadline's reference. */
  now: () => number;
  /** The caller's kill signal; no later child or fold may start after it aborts. */
  signal?: AbortSignal;
  /** Declared final-report labels for this direct developer step. */
  requiredOutputs?: readonly RequiredOutputItem[];
}

/** What the step decided; the machine reads `kind`. */
export interface DirectVerdict {
  kind: "delivered" | "fell-through";
  /** The commit the delivered head is. */
  head?: string;
  /** Why not, when the attempt fell through. */
  reason?: string;
  /** Which fold arm dropped the work, when a fold arm is why. The purse, config and no-head arms
   *  answer for themselves and carry no cause (`lean-direct-fell-cause.ts`). */
  fellCause?: DirectFellCause;
  /** The direct gate's own reading of the head it delivered. */
  verify?: DirectVerify;
  /** The protected paths this step's folds took back (#3269), on either verdict: the record's
   *  `directTakenBack` (`lean-direct-taken-back.ts`). */
  takenBack?: string[];
  /** The error a child died of, when the attempt fell through with nothing kept. */
  died?: Error;
  /** The dispatch rows this step bought, for the outcome's `dispatches`. */
  dispatches?: DispatchUsageRow[];
  /** Declared report sections missing or empty in the developer report. */
  missingRequiredOutputs?: string[];
  /** Selected developer report's per-item evidence for PR/hand-off rendering. */
  requiredOutputEvidence?: RequiredOutputCheck;
  /** The `attempts` mode's record, when that mode ran the step. */
  attempts?: AttemptsRecord;
  /** The whole-change reviews and any findings left after their one fix round. */
  ticketReview?: TicketReviewRecord;
}
