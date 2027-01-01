/**
 * lean/own-pr: which of a branch's open pull requests is the run's own.
 *
 * A forge lists every open pull request whose head has the branch's NAME, and a name belongs to no one
 * repository. The run's own is the one from this repository, and against the run's base when the run was given
 * one; every other row is passed over. This is the only place that matches a row by its head branch. Once
 * `publish` has recorded a pull request, the steps after it go by that number, and ask `mustBeFromHere` of it
 * before they write to it.
 */
import type { NormalizedPullRequest } from "../forge-types.ts";

/** The rows that are not known to come from another repository. */
export function fromHere(rows: readonly NormalizedPullRequest[]): NormalizedPullRequest[] {
  return rows.filter((pr) => pr.crossRepository !== true);
}

/** Is there a pull request on `branch`, and every one of them from another repository? */
export function onlyElsewhere(rows: readonly NormalizedPullRequest[], branch: string): boolean {
  const on = rows.filter((pr) => pr.headRefName === branch);
  return on.length > 0 && fromHere(on).length === 0;
}

/** Throws unless the forge says that `pr` is from this repository. */
export function mustBeFromHere(
  pr: Pick<NormalizedPullRequest, "number" | "crossRepository">,
): void {
  if (pr.crossRepository === false) return;
  throw new Error(
    pr.crossRepository === true
      ? `PR #${String(pr.number)} comes from another repository`
      : `the forge did not say which repository PR #${String(pr.number)} is from`,
  );
}

/** The run's own pull request among `rows`. Throws when the forge did not say which repository it is from. */
export function ownPr(
  rows: readonly NormalizedPullRequest[],
  branch: string,
  base?: string,
): NormalizedPullRequest | undefined {
  const own = fromHere(rows).find(
    (pr) =>
      pr.headRefName === branch &&
      (base === undefined || pr.baseRefName === undefined || pr.baseRefName === base),
  );
  if (own !== undefined) mustBeFromHere(own);
  return own;
}
