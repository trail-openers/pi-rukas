/** Options for one lens child, kept beside its spawn/retry contract. */
import type { ReviewerBoundGraceOpt } from "./adversarial-reviewer-grace.ts";
import type { DirectProgressObserver } from "./lean/direct-progress.ts";

/** Copy review options without evaluating live bound accessors, then apply child overrides. */
export function lensReviewChildOpts<T extends { callerCwd?: string }, O extends object>(
  opts: T,
  overrides: O,
): Omit<T, "callerCwd"> & O {
  const descriptors = Object.fromEntries(
    Object.entries(Object.getOwnPropertyDescriptors(opts))
      .filter(([key, descriptor]) => key !== "callerCwd" && descriptor.enumerable)
      .map(([key, descriptor]) => [key, { ...descriptor, configurable: true }]),
  );
  const result = Object.create(Object.prototype, descriptors);
  Object.defineProperties(result, Object.getOwnPropertyDescriptors(overrides));
  return result;
}

export type LensChildRunOpts = ReviewerBoundGraceOpt & {
  diff: string;
  cwd?: string;
  /** Parent session repository used for forge_read slug resolution. */
  sessionRepoRoot?: string;
  signal?: AbortSignal;
  progress?: DirectProgressObserver;
  /** #1024 — headless only: the child leads its own process group. */
  processGroup?: boolean;
  /** #1666 — a headless /work cycle's lens children run under trust. */
  workCycleTrust?: boolean;
  childBoundMs?: number; // #1242 — the round's lens bound (default: lensChildBoundMs)
  /** #2644 — the dispatching step's armed hung-request window, whole minutes. Threaded by lean's
   * review step (the only caller that arms one); absent means the child is bounded by its wall
   * clock alone. Unlike the bound above it is not clamped to an operator knob: there is none. */
  stallWindowMinutes?: number;
  evidence?: string;
  /** #1105 — the branch's prior-findings DATA block (lens-residuals.ts). */
  priorFindings?: string;
  /** #2261 — the ref range the review computed `diff` from. The bounded prompt
   * prints the command that re-reads the cut part of the diff from it, so the
   * lens can read an omitted file with its read-only tools. */
  diffRange?: { base: string; head: string };
  /** #2261 — the delta arm's full-branch orientation block, which shares the
   * prompt's ONE budget with the diff. */
  fullContext?: string;
  /** The resolved commit this review is about, for reviewer-tree isolation. */
  reviewedHeadSha?: string;
};
