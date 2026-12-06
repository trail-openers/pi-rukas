/**
 * lean/review-args — what the `review` step needs from the outside world to decide anything.
 *
 * Every sibling that participates in the proof review compiles against this shape. The six-lens and
 * adversarial gates it once carried are retired with their round shapes.
 */
import type { DeveloperContinuationFn } from "../developer-session-continuation.ts";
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
   */
  readyPr?: (repoRoot: string, branch: string) => Promise<void>;
}
