/**
 * headless/work-lean-pr — the PR-side readings of a lean run's record: whether it opened
 * a PR, what head that PR stands on, and whether the run's own gate cleared that exact
 * head.
 *
 * Split from `work-lean-result.ts` along the seam the fields already had: the status and
 * failure readers ask what the run DID, these ask what the run SHIPPED and who certified
 * it. They are also the readers `headless/work-lean-gates.ts` borrows rather than
 * restating — the two head fields on `gates.handback` and `prState` are one answer read
 * through these functions, which is the only reason two surfaces cannot tell two stories
 * about the same commit.
 *
 * The load-bearing rule is in `gateClearedPublishedHead`: a green is worth nothing unless
 * it is about the head that shipped, and a newest step with no outcome is a crash, not a
 * verdict. No review step marks a PR ready, so `prState` is `draft` for every PR that exists.
 */

import { isFullCommitSha } from "../commit-sha.ts";
import { certification } from "../lean-certified-head.ts";
import { validPrUrl } from "../lean/state-outcome.ts";
import type { Step } from "../lean/state.ts";
import { newestDecided } from "../lean/state.ts";
import type { IssueResult } from "./result.ts";

/**
 * The newest DECIDED `publish` step's URL, if the run got that far.
 *
 * `newestDecided` is the log's own rule (an outcome-less step is a crash
 * mid-step and has said nothing), so a newer `publish` that decided without a
 * URL reports no URL — reading one from an earlier publish would hand the host
 * the address of a PR this run replaced. The value is then re-checked with the
 * load-time rule `handback` applies rather than trusted: the log this projection
 * reads is a `Step[]`, and the loader is not the only thing that hands one over.
 * A URL that breaks the shape is not a link a host should open, and it is not a
 * PR either — which is why `prState` asks THIS function, not the raw field.
 */
export function prUrlOf(steps: Step[]): string | undefined {
  return validPrUrl(newestDecided(steps, "publish")?.outcome?.prUrl);
}

/**
 * The full head the publish step says it shipped: its typed `publishedHead`,
 * re-checked with the SAME shape rule the loader enforces — the loader is not the
 * only thing that hands a `Step[]` over (an in-memory log from a run that just
 * finished never passed through it), exactly as `prUrlOf` revalidates the URL.
 * A publish that recorded no head, or one that is not an oid, returns
 * `undefined`, and that is what makes `prState` refuse `ready`. The reason line's
 * `at <sha>` is NOT read: prose is what this field exists to replace.
 */
export function publishedHeadOf(publish: Step | undefined): string | undefined {
  const head = publish?.outcome?.publishedHead;
  return typeof head === "string" && isFullCommitSha(head) ? head : undefined;
}

/**
 * The newest step in the WHOLE log whose `state` matches, decided or not. Log
 * POSITION is what makes a verdict the run's current one — `newestDecided` would
 * skip an outcome-less step and let an older verdict speak for a gate that died.
 */
export function newestAttempt(steps: Step[], state: Step["state"]): Step | undefined {
  const at = lastAttempt(steps, state);
  return at < 0 ? undefined : steps[at];
}

/** The same reading as a POSITION, which is what a question about ORDER needs, and -1 when
 * the log holds no such step. Decided or not: a step that started and died is a step that
 * happened, and a `publish` that died mid-push is exactly the case an answer must not gloss
 * over. */
function lastAttempt(steps: Step[], state: Step["state"]): number {
  for (let i = steps.length - 1; i >= 0; i--) if (steps[i]?.state === state) return i;
  return -1;
}

/**
 * Did this run's own gate clear the head the PR stands on? The direct gate's green about that head, with
 * CI not red: the one certification rule (`lean-certified-head.ts`) answers for the head.
 */
export function gateClearedPublishedHead(steps: Step[], head: string | undefined): boolean {
  if (head === undefined) return false;
  const ci = newestAttempt(steps, "ci");
  if (ci !== undefined && ci.outcome?.kind !== "green") return false;
  const certified = certification(steps, head);
  return "head" in certified && certified.head === head;
}

/**
 * Was the PR ready, a draft, or was there no PR at all? The typed answer to the question exit 10 cannot ask.
 *
 * - `draft` — publish opened a PR. No step marks a PR ready in the lean flow, so every PR that exists is a
 *   draft, whatever its gate said; a host reads `gates.handback.verified` for the gate's own word.
 * - `none` — no publish step left a PR URL.
 */
export function prStateOf(steps: Step[]): IssueResult["prState"] {
  const publish = newestDecided(steps, "publish");
  if (publish === undefined || prUrlOf(steps) === undefined) return "none";
  return "draft";
}
