/**
 * lean-review-judged — the review step's typed statement of what it finished on.
 *
 * `review.rounds` and `review.waves` say what the step saw and pushed. Neither says which commit the
 * pass it RETURNED on read, and a `done` review names no head at all. `land` merges one exact commit,
 * so the step records that commit here, and how many blocking findings its last pass left. A step that
 * stopped before its last pass was judged writes none, and absence never licenses a merge.
 */
import { isFullCommitSha } from "./commit-sha.ts";

export interface ReviewJudged {
  /** The full head both gates of the returning pass read. */
  head: string;
  /** The findings at or above the run's bar that pass left unfixed. */
  blocking: number;
}

/** Why this is not a record the loader may carry, or `undefined`. An absent one is not a problem. */
export function judgedProblem(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const j = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof j.head !== "string" || !isFullCommitSha(j.head))
    return "outcome review.judged head must be a 40-hex commit sha";
  return Number.isSafeInteger(j.blocking) && (j.blocking as number) >= 0
    ? undefined
    : "outcome review.judged blocking must be a non-negative integer";
}

/** The field rebuilt from what {@link judgedProblem} checked, or no key. */
export const judgedField = (j: ReviewJudged | undefined): { judged?: ReviewJudged } =>
  j === undefined ? {} : { judged: { head: j.head, blocking: j.blocking } };
