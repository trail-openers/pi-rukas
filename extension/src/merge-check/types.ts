/**
 * merge-check/types — what the merge check is given and what each of its facts answers.
 *
 * A fact is something the driver established by running or reading, never a model's opinion. A fact
 * that could not be established is `unavailable`, which does not pass.
 */

export const FACT_NAMES = ["merge", "person", "ci", "full", "run", "review"] as const;
export type FactName = (typeof FACT_NAMES)[number];
export type FactState = "ok" | "failed" | "unavailable" | "hold" | "notNeeded";

export interface Fact {
  name: FactName;
  state: FactState;
  /** One line a person can act on. */
  why: string;
  seconds: number;
  /** What the fact rests on, for the record. */
  detail?: Record<string, unknown>;
}

export type MergeVerdict = "pass" | "no" | "hold";

export interface MergeCheckInput {
  repoRoot: string;
  base: string;
  head: string;
  /** What the change was asked to do: the ticket, or the PR's own text. */
  ticket: string;
  /** The project's full check, in place of its configured `verify.full`. */
  checkCommand?: string;
  /** Where the logs and scripts behind the facts are kept. */
  evidenceDir?: string;
}

/** The change merged into the base, as a commit in a scratch clone. Every later fact runs on it. */
export interface MergedTree {
  scratchRepo: string;
  baseSha: string;
  headSha: string;
  mergedSha: string;
  /** Repo-relative paths that differ between the base and the merged commit. */
  changed: string[];
}
