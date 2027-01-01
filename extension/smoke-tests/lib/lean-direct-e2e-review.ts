/**
 * lib/lean-direct-e2e-review — the review step this offline run stops at, wired once.
 *
 * The #2676 end-to-end row drives a whole lean run through the production start path with a real
 * child process, and everything above `review` is production wiring. The row keeps the production
 * step and `ReviewDeps`, replacing only `dispatch` so reviewer and fixer children answer without a
 * model. The step's own decisions, its gate ordering, its fold and its handback causes all still run.
 *
 * This module is the ONLY place the row may substitute review behaviour. `directDeps`, and therefore
 * the step under test, is never touched.
 */
import type { LeanHandler } from "../../src/lean/engine.ts";
import { reviewDeps } from "../../src/lean/review-deps.ts";
import { certifiedReview as reviewOutcome } from "../../src/lean-direct-certificate-read.ts";
import { e2eFixerAnswer } from "./lean-direct-e2e-seats.ts";

/** The production review handler with deterministic reviewer and fixer children. */
export function e2eReviewHandler(): LeanHandler {
  const deps = reviewDeps(true);
  return (ctx) =>
    reviewOutcome(ctx, {
      ...deps,
      dispatch: async (spec) => e2eFixerAnswer(spec.role),
    });
}
