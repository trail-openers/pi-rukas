/**
 * lean-direct-proof-review-salvage — what a proof reviewer left behind when a bound ended it (#2969).
 *
 * A bound that ends a reviewer with its evidence kept sets no `killCause` and leaves `ok` alone
 * (#2943), so the step's two failure guards do not see it and control would fall through to
 * `parseProofReply`: a reviewer cut mid-wander would read as a review that ANSWERED. The step names
 * the bound instead, and before it does, what the child already filed has to be read out of the bytes
 * it wrote — its reply, and the check files it laid in the scratch tree — so the record and the
 * counters carry them instead of reporting zero.
 *
 * The read is the SAME reader the unreadable-reply path uses (`proofReplyEvidence`), so the two arms
 * cannot disagree about what a finding-shaped line is: every line shaped like a finding counts, the
 * grammar-valid ones and the ones stated in prose alike, which is the same `total` the answered arms
 * carry. The check files are read best-effort: a file the child left behind it (its own mode bits, a
 * half-written script) must not turn the bound's own record into a throw.
 *
 * Nothing here decides whether the review counted. The step still returns `incomplete`, and
 * `facts.complete` is set only on the done path, so the lean review gate stays fail-closed exactly as
 * it does for every other incomplete proof review.
 */
import { proofReplyEvidence, treeRelative } from "./lean-direct-proof-review-checks.ts";
import type { ProofFinding } from "./lean-direct-proof-review-checks.ts";
import type { ProofNormalised } from "./lean-direct-proof-review-normalise.ts";
import { readChecks, trackedAt } from "./lean-direct-proof-review-tree.ts";
import type { ReviewDeps } from "./lean/review-args.ts";

/** What the ended child left that the record can still carry. */
export interface Salvage {
  /** Every finding-shaped line the reply carried — the step's `total`. */
  total: number;
  /** The grammar-valid findings, as tree-relative paths. */
  stated: ProofFinding[];
  /** The check files read out of the scratch tree, by path. */
  laid: ReadonlyMap<string, Buffer>;
  /** The normalisation notes the disclosure and the reason line carry. */
  normalised: (ProofNormalised | undefined)[];
  /** Why the findings were never judged, naming the bound. */
  unjudged: { verdict: string; why: string };
}

/**
 * Read what the ended reviewer filed. `bound` is the cause `boundedPartial` named (`repeat`,
 * `child-bound`, …) — it rides the record's `unjudged.why`, which is how a later reader tells a
 * bound end from a review that simply never got to the checks.
 */
export async function salvageProofReview(
  deps: ReviewDeps,
  child: {
    /** The reviewer's scratch tree, still standing at this point in the step. */
    scratch: string;
    head: string;
    base: string;
    text: string;
    bound: string;
  },
): Promise<Salvage> {
  const read = proofReplyEvidence(child.text);
  const stated = read.valid.map((f) => treeRelative(child.scratch, f));
  const written: string[] = [];
  for (const f of stated)
    if (!(await trackedAt(deps, child.scratch, [child.head, child.base], f.check)))
      written.push(f.check);
  let laid: ReadonlyMap<string, Buffer> = new Map();
  try {
    laid = readChecks(child.scratch, written);
  } catch {
    laid = new Map();
  }
  return {
    total: read.shaped,
    stated,
    laid,
    normalised: [read.normalised, { kinds: [], skipped: read.stated }],
    unjudged: { verdict: "not-checked", why: `ended by the ${child.bound} bound` },
  };
}
