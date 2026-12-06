/**
 * lean/review-git — the commit the `review` step reads, resolved from origin once.
 *
 * Both proof-review reads and the push refuse the same way: a head that cannot be resolved is a
 * review that cannot approve it, never a pass.
 */
import { isFullCommitSha } from "../commit-sha.ts";
import { resolveHeadShaOutcome } from "../review-head-sha.ts";
import type { ReviewDeps } from "./review-args.ts";
import { ReviewInfraError } from "./review-errors.ts";
import type { DispatchUsageRow } from "./step-budget.ts";

/**
 * The commit this round reviews: origin's branch, as a full sha.
 *
 * A read that could not run and a branch that does not exist are both fatal and
 * are stated DIFFERENTLY: the first says the review cannot approve a head it
 * cannot resolve, the second says there is nothing to review. Neither reads as
 * "an empty diff, nothing to change" — that is an approval with no bytes behind
 * it, and it is the failure this step's whole shape exists to make impossible.
 * The split comes from `resolveHeadShaOutcome`, the resolver the frozen driver's
 * review path already uses, rather than a local `rev-parse` whose stderr and exit
 * code were discarded and both answers collapsed into one.
 */
export async function reviewedHead(
  deps: ReviewDeps,
  repoRoot: string,
  branch: string,
  rows: DispatchUsageRow[],
): Promise<string> {
  const ref = `origin/${branch}`;
  const outcome = await resolveHeadShaOutcome(repoRoot, ref, deps.exec);
  // Narrowed on `sha` first, so `failed` is only read on the arm that has it.
  if (outcome.sha !== undefined) {
    if (isFullCommitSha(outcome.sha)) return outcome.sha;
    // A resolver that printed something which is not an oid is "git found no such
    // commit", not "git could not be asked" — the shape rule is this step's.
    return await refused(ref, false, rows);
  }
  return await refused(ref, outcome.failed, rows);
}

/** The refusal for a head this step cannot review, worded by WHY it cannot. */
async function refused(ref: string, failed: boolean, rows: DispatchUsageRow[]): Promise<never> {
  throw new ReviewInfraError(
    failed
      ? `could not ask git what ${ref} is, so the review cannot approve a head it cannot resolve`
      : `${ref} is not a commit this clone has, so there is nothing to review — and nothing to review is not a pass`,
    rows,
  );
}
