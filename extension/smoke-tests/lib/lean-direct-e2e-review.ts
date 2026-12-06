/**
 * lib/lean-direct-e2e-review — the review step this offline run stops at, wired once.
 *
 * The #2676 end-to-end row drives a whole lean run through the production start path with a real
 * child process, and everything above `review` is production wiring. `review` is the first step that
 * needs more than a stub `pi` and a `gh` shim honestly answer: its six-lens pass buys six reviewer
 * children, writes the review ledger, and requires the lens-reporter extension. So the row keeps the
 * production step and the production `ReviewDeps` and substitutes only the three calls that would buy
 * a model — `lens` (the six-lens pass), `adversarial` (one round of the gate) and `dispatch` (the
 * fixer) — all fields the wiring already declares as injectable. The step's own decisions, its gate
 * ordering, its fold and its handback causes all still run.
 *
 * This module is the ONLY place the row may substitute review behaviour. `directDeps`, and therefore
 * the step under test, is never touched.
 */
import { reviewDeps } from "../../src/lean/review-deps.ts";
import { certifiedReview as reviewOutcome } from "../../src/lean-direct-certificate-read.ts";
import type { LeanCtx } from "../../src/lean/state.ts";
import { e2eAdversarialAnswer, e2eCleanRound, e2eFixerAnswer } from "./lean-direct-e2e-seats.ts";

/** The production review handler with only the lens pass and the reviewers' children supplied. */
export function e2eReviewHandler(): (ctx: LeanCtx) => Promise<unknown> {
  const deps = reviewDeps(true);
  const answer = e2eAdversarialAnswer();
  const round = e2eCleanRound();
  return (ctx: LeanCtx) =>
    reviewOutcome(ctx, {
      ...deps,
      // The six-lens pass, one round of the adversarial gate, and the fixer.
      lens: (async () => round) as unknown as typeof deps.lens,
      adversarial: (async () => answer) as unknown as typeof deps.adversarial,
      dispatch: (async (spec: { role: string }) => e2eFixerAnswer(spec.role)) as unknown as typeof deps.dispatch,
    });
}
