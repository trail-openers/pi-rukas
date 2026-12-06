/**
 * lean/ci-excuse — a red FULL tier whose failures the base commit already had.
 *
 * When `ci`'s full tier exits non-zero, this module asks whether the base commit
 * already had those failures — in a throwaway sibling checkout of the run's
 * `baseSha` — and excuses only on what that probe printed. `verify`'s recorded base
 * set is not replayed: a comparison should rest on evidence a later reader can
 * re-derive. The accepted cost is one extra full-tier run per red full tier.
 *
 * The excuse needs the run's own project-test roster to tell a failure the base already
 * had from one the run's tests show passing. The direct route records no full roster,
 * so the line rule alone is never enough: with no roster the red stands.
 *
 * Neither half may rest on a run that observed nothing: the head side arrives
 * through {@link tierFailure}, which turns a kill, an overflow or an un-startable
 * command into an infrastructure throw, and `classifyBaseRun` is the base side's
 * equivalent guard.
 */
import type { CiDeps } from "./ci-deps.ts";
import type { HandlerCtx } from "./engine.ts";
import type { PreexistingTierRecord } from "./state-outcome-maps.ts";

/** The tier name the full tier's record is keyed by, in `ci`'s own outcome. */
export const CI_FULL_TIER = "full";

/**
 * A red full tier excused over the base commit, or `undefined` when it is not.
 *
 * `stream` is the head side — what the full tier printed on its red run in the
 * run's worktree — and `ran` the executor's result for that same run, carrying
 * the kill / overflow / `ENOENT` stamps. The base side is always this call's own probe of `baseSha`.
 */
export async function fullTierExcuse(_opts: {
  deps: CiDeps;
  ctx: HandlerCtx;
  full: string;
  wt: string;
  stream: string;
  ran: unknown;
}): Promise<PreexistingTierRecord | undefined> {
  // The direct route records no project-test roster, and the line rule alone cannot
  // tell a failure the base already had from one the run's tests show passing. Until
  // a roster is recorded again, the red stands.
  return undefined;
}
