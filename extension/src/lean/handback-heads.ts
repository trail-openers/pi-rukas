import { isFullCommitSha } from "../commit-sha.ts";
import { gateVerifiedHead } from "../lean-direct-land.ts";
/**
 * lean/handback-heads — the one reading of the step log that says which head a handback ships
 * and whether its exact-head gate cleared it.
 *
 * A refused landing stands over the head publish recorded. A draft publish and a direct-only review
 * are the other readings: their heads may not have been judged by a gate of the run.
 */
import { directRunHead, directUnverifiedReason } from "../lean-direct-review-switch.ts";
import type { HandbackFindings } from "../lean-handback-cause.ts";
import { leanReviewIncompleteHeadEnabled } from "../lean-review-incomplete-head-switch.ts";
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
 * The head a handback of this log should ship, or the reason it cannot. A refused land ships the publish
 * head with the shared gate verdict; a draft publish ships its own head unverified; a review ships origin's
 * head with the gate verdict. Every other log has nothing to ship.
 */
export function handbackHeads(steps: Step[], onOrigin?: string): HandbackFindings {
  const newest = newestDecidedWorkStep(steps);
  if (newest?.outcome === undefined) return { applies: false };
  if (newest.state === "land" && newest.outcome.kind === "refused") {
    const head = newestDecided(steps, "publish")?.outcome?.publishedHead;
    if (typeof head !== "string" || !isFullCommitSha(head)) return { applies: false };
    return {
      applies: true,
      shippedHead: head,
      shippedVerified: gateVerifiedHead(steps, head, true),
    };
  }
  if (newest.state === "publish") {
    // The same rule `land.ts` and `ci.ts` apply to a head: a full commit sha, else nothing to name.
    const head = newest.outcome.publishedHead;
    if (typeof head !== "string" || !isFullCommitSha(head)) return { applies: false };
    return { applies: true, shippedHead: head, shippedVerified: false };
  }
  if (newest.state !== "review") return { applies: false };
  // A direct-only run's review, whatever it decided: origin's head is the one to record, unverified.
  if (newest.outcome.kind === "error" && !leanReviewIncompleteHeadEnabled())
    return { applies: false };
  return {
    applies: true,
    reason: directUnverifiedReason(steps, onOrigin),
    fallbackHead: directRunHead(steps),
  };
}
