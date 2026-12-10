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
 * The salvage is BOUNDED the way the run path bounds itself. A wanderer ended by the bound can
 * hold hundreds of finding-shaped lines and the same number of check files, and this arm reads the
 * child's WHOLE accumulated reply — so `stated`/`judged` are capped at `PROOF_MAX_FINDINGS` (the
 * run path's own cap, applied by index the way it applies it), at most the cap of check files is
 * read, and the reason's disclosure is a fixed number of rows plus one `+K more` clause. `total`
 * still counts every shaped line, so `findings`/`proven`/`unproven` stay truthful about a review
 * that filed more than it kept.
 *
 * Nothing here decides whether the review counted. The step still returns `incomplete` and
 * `facts.complete` is set only on the done path, so the lean review gate stays fail-closed exactly
 * as it does for every other incomplete proof review — and the child is NOT re-asked: the bound
 * ended it, so an ask would go to a session whose process is gone.
 */
import { neutraliseEvidence } from "./comment-evidence.ts";
import {
  PROOF_MAX_FINDINGS,
  PROOF_SEVERITIES,
  type ProofFinding,
  proofReplyEvidence,
  treeRelative,
} from "./lean-direct-proof-review-checks.ts";
import type { ProofNormalised } from "./lean-direct-proof-review-normalise.ts";
import { readChecks, trackedAt } from "./lean-direct-proof-review-tree.ts";
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import type { DispatchResult } from "./types.ts";

/** How many kept findings one reason line discloses. The run path bounds its disclosure by
 *  clipping (`DISCLOSURE_MAX`); this arm bounds it by COUNT, because it has to say what it
 *  dropped and a clipped row list cannot. */
export const BOUND_END_DISCLOSURE_ROWS = 5;

/** The whole KEPT clause's ceiling, characters — the bound that makes the arm's reason short. */
const BOUND_END_DISCLOSURE_MAX = 1200;

/** How much of an ended child's reply the arm reads: the last this many characters.
 *  `proofReplyEvidence` is O(valid x stated) over what it is handed, and every prose-stated line of it
 *  becomes its own SKIPPED row in the reason — so an unbounded reply is unbounded work and an
 *  unbounded clause whatever the caps above then keep. 32 KB of tail is a hundred-odd finding-shaped
 *  lines, well past `PROOF_MAX_FINDINGS`, so the arm reads enough to count and disclose and the HEAD of
 *  an over-long reply is not read. Sized with the module's own disclosures (rows x `MAX_RENDERED_CHARS`
 *  with room to count what was dropped), not with a prompt body the way `ISSUE_MAX` is. */
export const BOUND_END_REPLY_MAX = 32 * 1024;

/** How many of those prose-stated lines the reason discloses. The input cap bounds the WORK and the
 *  COUNT of rows a reply can produce (at worst one row per `BOUND_END_REPLY_MAX / MAX_RENDERED_CHARS`,
 *  and far more once rows get short), but a clause of even two hundred rows is no longer a disclosure
 *  anyone reads — so the rows are capped where they are built, and `+K more` says what fell off. */
export const BOUND_END_DISCLOSURE_STATED_ROWS = 20;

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
  // Only the TAIL: the head of an over-long reply is not read (`BOUND_END_REPLY_MAX`).
  const read = proofReplyEvidence((child.result.text ?? "").slice(-BOUND_END_REPLY_MAX));
  // CRITICAL first, then the reviewer's own order — the ordering the run path applies before it
  // caps by index, so the cap never skips the most serious findings of an ended review.
  const all = read.valid
    .map((f) => treeRelative(child.scratch, f))
    .sort((a, b) => PROOF_SEVERITIES.indexOf(a.severity) - PROOF_SEVERITIES.indexOf(b.severity));
  // The cap, applied the way the run path applies it: the first N are kept, the remainder is
  // COUNTED (`total` is every shaped line) and never silently dropped.
  const stated = all.slice(0, PROOF_MAX_FINDINGS);
  const written: string[] = [];
  for (const f of stated)
    if (!(await trackedAt(deps, child.scratch, [child.head, child.base], f.check)))
      written.push(f.check);
  let laid: ReadonlyMap<string, Buffer> = new Map();
  try {
    // At most the cap of check files, and only for the findings kept above.
    laid = readChecks(child.scratch, written.slice(0, PROOF_MAX_FINDINGS));
  } catch {
    laid = new Map();
  }
  return {
    total: read.shaped,
    stated,
    laid,
    normalised: [
      read.normalised,
      // The rows are capped at the source, with the dropped count carried in the SAME row so the
      // existing disclosure form renders it: `normalisedNote` joins `skipped` with ` / ` verbatim.
      {
        kinds: [],
        skipped:
          read.stated.length <= BOUND_END_DISCLOSURE_STATED_ROWS
            ? read.stated
            : [
                ...read.stated.slice(0, BOUND_END_DISCLOSURE_STATED_ROWS),
                `+${String(read.stated.length - BOUND_END_DISCLOSURE_STATED_ROWS)} more prose-stated lines`,
              ],
      },
    ],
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

/**
 * The bound end's disclosure — the kept findings, at most `BOUND_END_DISCLOSURE_ROWS` of them,
 * plus one `+K more` clause for what the reply filed past them. Each row is neutralised on its
 * own (one long claim cannot push the rest off) and the whole clause is then clipped, so the
 * reason this arm returns has a bounded length whatever the child's reply held.
 */
export function boundEndDisclosure(judged: readonly Judged[], bound: string): string {
  if (judged.length === 0) return "";
  const shown = judged.slice(0, BOUND_END_DISCLOSURE_ROWS);
  const rows = shown
    .map(
      ({ finding: f }) =>
        `${f.severity} unproven (ended by the ${bound} bound): ${f.claim} (${f.check})`,
    )
    .map(neutraliseEvidence)
    .join(" / ");
  const dropped = judged.length - shown.length;
  return `; KEPT: ${(dropped === 0 ? rows : `${rows} / +${String(dropped)} more`).slice(0, BOUND_END_DISCLOSURE_MAX)}`;
}
