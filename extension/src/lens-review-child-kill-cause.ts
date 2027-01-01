/**
 * lens-review-child-kill-cause — the classes of a lens child's death that are
 * NOT transient, as one predicate.
 *
 * `runLens` retries a child up to `MAX_LENS_ATTEMPTS` times, and the retry loop
 * exists for transient causes: a provider blip, a dropped pipe. Several causes
 * are not transient at all, and re-spending a bound on one is pure loss — the
 * lens comes back with the same verdict after paying for the same death again.
 * Measured on one such class: twelve children, ~15 minutes, and ~4M input tokens
 * charged to reach the same `REVIEW_INCOMPLETE`.
 *
 * The predicate is extracted from the retry loop for the §12 size cap, not for
 * reuse: it is the whole of the loop's "never retry" rule, and it reads the
 * result the spawn returned rather than any flag a caller set.
 */
import type { DispatchResult } from "./types.ts";

/** The kill causes that are a SELF-inflicted cap or a deterministic refusal.
 *
 * - `loop` / `token-budget` — the child ran away; a retry would run away again.
 * - `child-bound` — the child ended at its run bound; a retry spends the bound
 *   again on a child that did not answer within it.
 * - `review-skill-reread` — the re-read cap ended it for reloading its own
 *   SKILL.md; the retry would reload the same file, the exact shape the cap
 *   exists to stop.
 * - `tool-call-cap` — the caller's ceiling ended it; retrying spends the same
 *   ceiling again.
 * - `no-progress` — nothing moved; another attempt watches nothing move again.
 * - `stall` — the model request hung and the step's stall lever ended it. This
 *   is the least transient death on the list: re-spawning pays for the same
 *   hung request up to three more times.
 *
 * #2943 adds a SECOND channel, because the repeated-message bound ends its child without a
 * kill cause at all: its end is recorded on `boundedPartial` precisely so the findings the
 * child already filed are not read as a failed dispatch. `killCause` alone therefore cannot
 * answer this question for a reviewer — a wandering lens would collect a fresh full set of
 * attempts, which is the ~40-minute, ~40 M-token re-spend this ticket exists to remove. A
 * lane carrying the bound's facts has already spent its bound, and gets no more.
 */
const NEVER_RETRIED: readonly string[] = [
  "loop",
  "token-budget",
  "child-bound",
  "review-skill-reread",
  "tool-call-cap",
  "no-progress",
  "stall",
];

/** Should this child's death be retried at all? */
export function lensRetryAllowed(result: DispatchResult | undefined): boolean {
  if (result === undefined) return true;
  // #2943 AC3 — a reviewer a bound ENDED (the repeat detector, or a run bound) is not
  // transient whatever its cause says, and the repeat bound deliberately sets no cause.
  if (result.boundedPartial !== undefined) return false;
  return !(result.killCause !== undefined && NEVER_RETRIED.includes(result.killCause));
}
