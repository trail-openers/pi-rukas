import type { VerifyExec, VerifyRosterConfig, VerifyTiers } from "./verify-types.ts";

/**
 * What `verify` reaches outside itself.
 *
 * `loadConfig` reads `.pi/work.json` at the run's base sha, never the working tree: a run cannot rewrite
 * the rules it is judged by mid-cycle. Its return is widened to the fields the PROJECT-TEST ROSTER reads
 * (`roster`, `testDir`, `testGlob`), whose inventory is likewise a fact about the base commit.
 */
export interface VerifyDeps {
  exec: VerifyExec;
  loadConfig: (
    repoRoot: string,
    baseSha: string,
  ) => Promise<{ verify: VerifyTiers & Partial<VerifyRosterConfig>; detection?: string }>;
  /** The committed `.pi/verify-cmd` at HEAD; `undefined` when there is none. */
  readVerifyCmd?: (wt: string, head: string) => Promise<string | undefined>;
  /** Bounds every tier and frozen-test run; a test shortens it to observe a hang. */
  timeoutMs?: number;
  /**
   * The issue body the run's contract lives in. `verifyDeps()` supplies the forge read; a test
   * injects the text its case needs. An unreadable body is INFRASTRUCTURE, never a verdict:
   * reporting a green over criteria the gate never saw would be the gate claiming a check it did
   * not make. Returning no criteria is correct only when the body parsed and simply holds none.
   */
  fetchIssueBody: (repoRoot: string, issue: number) => Promise<string>;
  /**
   * Run the step without the project-test roster: no enumeration, no suite run, no roster on the record,
   * and none of the roster's hand-backs. Test-only, for the cases that pin the release before the roster.
   * An opt-out, so deps that say nothing about the roster run it.
   */
  skipRoster?: true;
}

/** The step log's newest red reason is pasted into a prompt; that bounds it. */
export const RED_REASON_CLIP = 4096;
/**
 * How much of the TAIL the clip keeps — the larger half, because a runner prints what it is done
 * with last: pytest's warnings summary fills the head, and the `FAILED` block and its tally are
 * what the builder has to read.
 */
export const RED_REASON_TAIL_CLIP = 3072;

/**
 * Clip a red reason to {@link RED_REASON_CLIP}, keeping HEAD and TAIL around an elision marker.
 * `build`'s re-entry prompt re-clips through this function, so record and prompt agree.
 */
export function clipReason(reason: string): string {
  if (reason.length <= RED_REASON_CLIP) return reason;
  const head = RED_REASON_CLIP - RED_REASON_TAIL_CLIP - 1;
  return `${reason.slice(0, head)}…${reason.slice(reason.length - RED_REASON_TAIL_CLIP)}`;
}
