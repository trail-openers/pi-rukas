/**
 * lean/review-args — what the `review` step needs from the outside world to decide anything.
 *
 * Every sibling that participates in the proof review compiles against this shape.
 */
import type { DeveloperContinuationFn } from "../developer-session-continuation.ts";
import type { PartRow } from "../lean-direct-parts-record.ts";
import type { PartPlant } from "../lean-direct-parts.ts";
import type { PrReadBack } from "../lean-pr-read-back.ts";
import type { ExecFn } from "../worktree.ts";
import type { BuildDispatch } from "./build-types.ts";
import type { WorkConfig } from "./config.ts";

export interface ReviewDeps {
  headless: boolean;
  exec: ExecFn;
  dispatch: BuildDispatch;
  continueSession?: DeveloperContinuationFn;
  fetchIssueBody: (repoRoot: string, issue: number) => Promise<string>;
  loadConfig: (repoRoot: string, baseSha: string) => Promise<WorkConfig>;
  /**
   * Mark the run's PR ready for review. Called by a direct-only run whose certificate is clean, with
   * `PI_ENSEMBLE_LEAN_DIRECT_LAND` on, BEFORE `review` hands the head to `ci`. Absent, a clean direct
   * head cannot be marked ready, so the step refuses it. Production is `forge.prReady`.
   *
   * Answers what the forge was READ to say about the PR afterwards, never the state asked for, and
   * `undefined` when it did not say. Throws only when the mark itself failed.
   */
  readyPr?: (
    repoRoot: string,
    /** The PR that `publish` recorded. */
    prNumber: number,
    /** What the review found and lets ship, posted on the PR; `""` for nothing. */
    listed: string,
  ) => Promise<PrReadBack | undefined>;
  /**
   * Post `body` as a comment of its own on the run's PR: the parts no test checks, on a review that marks
   * nothing ready and buys no repair. Production asks the PR is the run's own first, as `readyPr` does.
   */
  commentPr?: (repoRoot: string, prNumber: number, body: string) => Promise<void>;
  /** The bodies of the run's PR comments, so a comment the PR already holds is not posted again. */
  readComments?: (repoRoot: string, prNumber: number) => Promise<string[]>;
  /**
   * Judge the breaks the proof review made of the issue's parts, at the head: one row each, `held`,
   * `unseen` or `not-judged`. Absent, no break is judged and the review is asked for none. Production
   * runs the package's tests in a plant tree of the issue's own (`lean-direct-parts-judge.ts`).
   */
  judgeParts?: (
    plants: readonly PartPlant[],
    at: {
      repoRoot: string;
      scratch: string;
      head: string;
      issue: number;
      stop: () => string | undefined;
      /** The ms the review has left before `stop` says stop. */
      left: () => number;
    },
  ) => Promise<PartRow[]>;
}
