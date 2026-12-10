/**
 * lean-direct-proof-review-bound-end — what a proof reviewer kept when a bound ended it (#2969).
 *
 * A bound that ends a reviewer with its evidence kept sets no `killCause` and leaves `ok` alone
 * (#2943), so the step's two failure guards do not see it and control would fall through to
 * `parseProofReply`: a reviewer cut mid-wander would read as a review that ANSWERED. The step
 * names the bound instead, and before it does, what the child already filed has to be read out of
 * the bytes it wrote — its reply, and the check files it laid in the scratch tree — so the record,
 * the counters and the disclosure carry them instead of reporting zero.
 *
 * The read is the SAME reader the unreadable-reply path uses (`proofReplyEvidence`), so the two
 * arms cannot disagree about what a finding-shaped line is. The check files are read best-effort:
 * a file the child left behind it (its own mode bits, a half-written script) must not turn the
 * bound's own record into a throw.
 *
 * Nothing here decides whether the review counted. The step still returns `incomplete` and
 * `facts.complete` is set only on the done path, so the lean review gate stays fail-closed exactly
 * as it does for every other incomplete proof review — and the child is NOT re-asked: the bound
 * ended it, so an ask would go to a session whose process is gone.
 */
import {
  type ProofFinding,
  proofReplyEvidence,
  treeRelative,
} from "./lean-direct-proof-review-checks.ts";
import type { ProofNormalised } from "./lean-direct-proof-review-normalise.ts";
import { readChecks, trackedAt } from "./lean-direct-proof-review-tree.ts";
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import type { DispatchResult } from "./types.ts";

/** What the ended child left that the step's record, counters and disclosure can still carry. */
export interface BoundEndKept {
  /** Every finding-shaped line the reply carried — the step's `findings` count. */
  total: number;
  /** The grammar-valid findings, as tree-relative paths — what the record is written from. */
  stated: ProofFinding[];
  /** The check files read out of the scratch tree, by path. */
  laid: ReadonlyMap<string, Buffer>;
  /** The normalisation notes the disclosure and the reason line carry. */
  normalised: (ProofNormalised | undefined)[];
  /** The kept findings judged as never-run, so they are DISCLOSED and never counted as proven. */
  judged: Judged[];
  /** Why the findings were never judged, naming the bound. */
  unjudged: { verdict: string; why: string };
}

/**
 * Read what the ended reviewer filed. `result` is the dispatch's own record: its `text` is the
 * reply, and `boundedPartial.bound` names the bound that ended the child and rides every why.
 */
export async function keepBoundEndFindings(
  deps: ReviewDeps,
  child: {
    /** The reviewer's scratch tree, still standing at this point in the step. */
    scratch: string;
    head: string;
    base: string;
    result: DispatchResult;
  },
): Promise<BoundEndKept> {
  const bound = String(child.result.boundedPartial?.bound);
  const read = proofReplyEvidence(child.result.text ?? "");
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
    judged: stated.map((finding) => ({
      finding,
      verdict: {
        proven: false,
        notRun: true,
        why: `ended by the ${bound} bound before its check ran`,
      },
    })),
    unjudged: { verdict: "not-checked", why: `ended by the ${bound} bound` },
  };
}
