/**
 * lean/review-waves — the one predicate for whether a finding reaches the blocking bar. The land rule
 * reads it (`lean-land-review.ts`); the six-lens wave that once read it is retired.
 */
import type { Severity } from "../lens-review-format.ts";
import { SEVERITY_RANK } from "../lens-review-format.ts";
import type { Finding } from "../lens-review-types.ts";

/**
 * Does a row reach the bar the step was told to review at? THE ONE PREDICATE both bars read — the
 * wave bar in {@link lensBlocks} and the re-review's carried-row scan in `review-step.ts`
 * (`reviewedPass`) — because two rules over the same `SEVERITY_RANK` drift apart and only show up
 * when a round's verdict and the step's decision disagree about the same row. The bar is the
 * `Severity` `ReviewDeps.reviewThreshold` resolved once at the run's base commit, never a constant
 * here.
 *
 * The unknown-severity arm is why this is a function: a row is parsed model output, and one whose
 * `severity` is missing or outside the four schema values is not a row below the bar, so an
 * unrecognised severity counts as blocking.
 */
export function atOrAboveBar(f: { severity: Finding["severity"] }, threshold: Severity): boolean {
  // An own-property lookup, not a bare subscript: `SEVERITY_RANK["__proto__"]` resolves to a
  // prototype member rather than `undefined`, which would read as a rank clearing the bar.
  const rank = Object.hasOwn(SEVERITY_RANK, f.severity) ? SEVERITY_RANK[f.severity] : undefined;
  return rank === undefined || rank <= SEVERITY_RANK[threshold];
}
