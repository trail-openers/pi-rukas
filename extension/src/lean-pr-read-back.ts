/**
 * lean-pr-read-back — what the forge answered about the run's PR after `review` marked it ready, and the
 * one rule that says whether that answer still stands.
 *
 * `publish` opens every PR as a draft, so its own `draft` is about the moment before the review. `prState`
 * (`headless/work-lean-pr.ts`) and the handback comment (`lean-direct-review-switch.ts`) both ask
 * {@link prReadBackReady}, so the document and the comment cannot tell two stories about one PR.
 */
import { isFullCommitSha } from "./commit-sha.ts";
import type { Step } from "./lean/state.ts";

/** One forge answer: the PR's draft state, and the head the PR stood on in that same answer. */
export interface PrReadBack {
  head: string;
  draft: boolean;
}

/** Why a saved record is not one a review step wrote, or `undefined`. */
export function prReadBackProblem(value: unknown): string | undefined {
  const v = value as { head?: unknown; draft?: unknown } | null;
  if (typeof v !== "object" || v === null || typeof v.draft !== "boolean")
    return "outcome prReadBack must hold a boolean draft";
  if (typeof v.head !== "string" || !isFullCommitSha(v.head))
    return "outcome prReadBack.head must be a 40-hex commit sha";
  return undefined;
}

/** The record a value holds, or nothing when either half is missing: a forge that did not say is no answer. */
export function prReadBackField(value: unknown): { prReadBack?: PrReadBack } {
  if (prReadBackProblem(value) !== undefined) return {};
  const { head, draft } = value as PrReadBack;
  return { prReadBack: { head, draft } };
}

/**
 * Is the PR ready by the newest thing the forge was read to say about it after the review? `undefined` when
 * the newest review holds no answer, or a publish attempt, decided or not, came after it: nothing newer than
 * publish's own record is known. An answer about another head than the one published is `false`.
 */
export function prReadBackReady(steps: readonly Step[]): boolean | undefined {
  const newest = (state: Step["state"]): number => steps.map((s) => s.state).lastIndexOf(state);
  // `land` put the PR back to draft, and read the forge to say so.
  if (steps[newest("land")]?.outcome?.draft === true) return false;
  const seen = steps[newest("review")]?.outcome?.prReadBack;
  const publish = newest("publish");
  if (seen === undefined || publish > newest("review")) return undefined;
  return !seen.draft && seen.head === steps[publish]?.outcome?.publishedHead;
}
