/**
 * lean/review-entry — the checks a `review` step refuses BEFORE it pays for
 * anything, and nothing else.
 *
 * The proof review's verdicts are about the WORK under review; these checks are about
 * whether the step may start at all — is the ref it will push a legal name, is it a name
 * this step may push, is the base a commit at all. Each answers from state-file data
 * before a child is dispatched or a ref is moved.
 *
 * **Placement is the contract.** The step calls this before any child is paid for and
 * before the proof review's worktree is reset or a ref is written, so a hostile
 * state-file name is refused before it does any damage. The cheap `netRefProblem` stays
 * at the push site as a second layer.
 *
 * `assertPublishableBranch` is `publish`'s own decision, REUSED rather than a third
 * validator written for the review push. Its FAIL-CLOSED mainline rule travels with
 * it: a clone that cannot read its own `origin/HEAD` and has no `gh` does not skip
 * the rule, it gets asked of origin over the transport this step's own push uses, and
 * a mainline neither will name refuses the push. `exec` is the step's executor for
 * that reason — a guard that probed on a different seam than the push would be
 * answered by a different machine than the one it is protecting.
 */
import { isFullCommitSha } from "../commit-sha.ts";
import type { MainlineExecFn } from "../probe-cause.ts";
import { assertSafeRef } from "../worktree-loss.ts";
import { assertPublishableBranch } from "./publish-deps.ts";
import { ReviewInfraError } from "./review-errors.ts";

/**
 * Refuse a run this step must not start, before any child is paid.
 *
 * Called ONCE per attempt, from the top of the proof review: the mainline resolution
 * spawns two subprocesses (`resolveMainline` reads `origin/HEAD`, then `gh repo view`),
 * and the answer cannot change while the step runs, so it is asked once rather than
 * beside each gate pass.
 *
 * The `branch` handed in is already the derived push target
 * (`specifyBranch(run.branch, issue)`), i.e. state-file data rather than a name
 * this cycle chose — which is the whole reason it gets `publish`'s guard and not
 * just `assertSafeRef`. Throws `ReviewInfraError` with no `rows`: this is the
 * step's first event and nothing has been dispatched, so the empty default is the
 * whole truth rather than a dropped cost record.
 */
export async function assertReviewEntry(opts: {
  repoRoot: string;
  branch: string;
  base: string;
  exec: MainlineExecFn;
}): Promise<void> {
  const { repoRoot, branch, base, exec } = opts;
  // Legality first: a name git will not accept as a ref is refused before anything
  // is asked of the network, and `base` gets the same treatment because the diff
  // range is built from it.
  try {
    assertSafeRef(branch);
    if (base !== "") assertSafeRef(base);
  } catch (err) {
    throw new ReviewInfraError((err as Error).message);
  }
  if (!isFullCommitSha(base))
    throw new ReviewInfraError(
      `the run has no base commit to review against: ${JSON.stringify(base.slice(0, 80))}`,
    );
  // Publishability second: legality does not make a name PUSHABLE (`main` is legal,
  // and `+x` is legal and reads as a force), so this is the half `review` never had
  // while `publish` had it all along.
  try {
    await assertPublishableBranch(repoRoot, branch, exec);
  } catch (err) {
    throw new ReviewInfraError((err as Error).message);
  }
}
