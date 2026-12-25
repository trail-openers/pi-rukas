import { isFullCommitSha } from "../commit-sha.ts";
/**
 * lean/handback-heads — the one reading of the step log that says whether a handback is standing over
 * a published head no gate of the run certified, and which head it should name.
 *
 * A draft publish puts unverified bytes on origin's branch, and nothing after it moves the branch: no
 * review and no fix step runs, so the published head is the head that stands.
 */
import type { HandbackFindings } from "../lean-handback-cause.ts";
import { REPORT_STATES, type Step, newestDecided } from "./state.ts";

/**
 * The newest step that was WORK and carried a verdict — an undecided write-ahead is not a verdict, it is the
 * re-verification that never happened. Shared with `handback.ts`, whose cause readers scan the same log.
 */
export function newestDecidedWorkStep(steps: readonly Step[]): Step | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step === undefined || step.outcome === undefined) continue;
    if (REPORT_STATES.includes(step.state)) continue;
    return step;
  }
  return undefined;
}

/**
 * The head a handback of this log should name: the newest decided publish's head, unverified. A log with
 * no decided publish has nothing to name.
 */
export function handbackHeads(steps: Step[]): HandbackFindings {
  // The same rule `ci.ts` applies to a head: a full commit sha, else nothing to name.
  const head = newestDecided(steps, "publish")?.outcome?.publishedHead;
  if (typeof head !== "string" || !isFullCommitSha(head)) return { applies: false };
  return { applies: true, shippedHead: head, shippedVerified: false };
}
