/**
 * lean-direct-proof-reviewer — the one purchase of the direct proof reviewer (`lean-direct-proof-review.ts`).
 *
 * Moved out of the review step so the step and the early start (`lean-direct-early-review.ts`) buy the
 * same child the same way: one `FIXER_ROLE` dispatch (the seat must write its checks) in the scratch
 * tree, fenced to it, bounded by the tighter of the step's armed budget and the adversarial reviewer's
 * own `adversarialChildBoundMs`, and billed under {@link PROOF_REVIEWER_ROLE} so a reader counting
 * fixer rows as "a fix wave ran" does not count it. `signal` is the early start's own abort, joined to
 * the budget's; absent, the dispatch options are the step's own, key for key.
 */
import type { DirectVerifyRecord } from "./lean-direct-fields.ts";
import { proofReviewPrompt } from "./lean-direct-proof-review-prompt.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { fixWriteFence } from "./lean/review-deps.ts";
import { ReviewInfraError } from "./lean/review-errors.ts";
import type { ContractSource } from "./lean/state-derived-spec.ts";
import {
  type BudgetArms,
  type BudgetFired,
  type DispatchUsageRow,
  FIXER_ROLE,
  dispatchUsageRow,
} from "./lean/step-budget.ts";
import { adversarialChildBoundMs } from "./review-bounds.ts";
import { tighterBound } from "./spawn-child-bound.ts";
import type { DispatchResult } from "./types.ts";

/** The label the reviewer's cost row is billed under. */
export const PROOF_REVIEWER_ROLE = "proof-reviewer";

/** The reviewer's cost row. */
export function proofReviewerRow(result: DispatchResult): DispatchUsageRow {
  return { ...dispatchUsageRow(result), role: PROOF_REVIEWER_ROLE };
}

export interface ProofReviewerPurchase {
  deps: ReviewDeps;
  repoRoot: string;
  issue: number;
  issueBody: string;
  run: ContractSource;
  base: string;
  head: string;
  /** The direct gate's record; `gateRunning` says it does not exist yet. */
  directVerify: DirectVerifyRecord | undefined;
  gateRunning?: true;
  testRunner: string | undefined;
  scratch: string;
  /** One child's arms, read as it is sent. */
  arm: () => BudgetArms;
  /** Rows a start failure carries onto its refusal. */
  rows: DispatchUsageRow[];
  signal?: AbortSignal;
}

/** Buy the reviewer and read whether its own arming ended it. Throws only a refused start. */
export async function buyProofReviewer(
  o: ProofReviewerPurchase,
): Promise<{ result: DispatchResult; fired: BudgetFired | undefined }> {
  const budget = o.arm();
  const { childBoundMs: budgetBoundMs, ...arms } = budget.opts;
  const joined =
    o.signal === undefined
      ? {}
      : { signal: arms.signal === undefined ? o.signal : AbortSignal.any([arms.signal, o.signal]) };
  let result: DispatchResult;
  try {
    result = await o.deps.dispatch(
      {
        role: FIXER_ROLE,
        cwd: o.scratch,
        prompt: proofReviewPrompt({
          issue: o.issue,
          issueBody: o.issueBody,
          run: o.run,
          base: o.base,
          head: o.head,
          directVerify: o.directVerify,
          ...(o.gateRunning === undefined ? {} : { gateRunning: o.gateRunning }),
          testRunner: o.testRunner,
        }),
      },
      {
        childBoundMs: tighterBound(budgetBoundMs, adversarialChildBoundMs()),
        writeFence: fixWriteFence(o.scratch, o.repoRoot, o.issue),
        ...arms,
        ...joined,
      },
    );
  } catch (err) {
    throw new ReviewInfraError(
      `the proof reviewer could not be started: ${(err as Error)?.message ?? String(err)}`,
      o.rows,
    );
  }
  return { result, fired: budget.fired(result) };
}
