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
 * The salvage reads a bounded head-and-tail selection of finding evidence so an early finding is
 * not lost to a tail-only read. The existing `PROOF_MAX_FINDINGS` cap still governs the durable
 * valid-finding set, check probes and verdict rows; a budget stop's handback instead retains every
 * valid finding. Prose rows have their own disclosure cap. The reason's disclosure is a fixed number
 * of rows plus one `+K more` clause, while `total` counts every shaped line in the retained selection.
 *
 * What a salvage decides about the review is split from what it reads out of the bytes, and the
 * split is the whole contract of this file: a bound that ENDED the child mid-work says the review
 * never returned, so `facts.complete` stays unset and the step's reason is the disclose-only form
 * with the bound's clause on it (#2996). A bound that ended it OVER ITS BUDGET, or a step-clock or
 * budget stop, is the opposite fact — the seat's levers were spent, which is exactly what
 * `review-incomplete` and the `budget` cap mean — so those keep `incomplete`.
 *
 * And the child is NOT re-asked either way: the bound ended it, so an ask would go to a session
 * whose process is gone.
 *
 * #3017 — two facts this arm used to assert without looking. A salvage is not a run: nothing here
 * executes a check, so `laid` is bytes read out of the scratch tree and says nothing about whether
 * the HEAD tree holds them — `laidPaths` is the set that is NOT verified, and the step names it on
 * the reason and the record. And the ended reviewer's own closing prose is not evidence either: a
 * reply with no finding-shaped line at all hands back its last words as a labelled `claimRows` row,
 * so the handback can say the reviewer CLAIMED a review without quoting those words as the review's
 * reason (#3017 AC4).
 */
import { neutraliseEvidence } from "./comment-evidence.ts";
import {
  PROOF_MAX_FINDINGS,
  PROOF_SALVAGE_STATED_ROWS,
  PROOF_SEVERITIES,
  type ProofFinding,
  REVIEW_DONE,
  proofReplyEvidence,
  treeRelative,
} from "./lean-direct-proof-review-checks.ts";
import {
  PROOF_SALVAGE_MAX,
  type ProofNormalised,
  proofSalvageText,
} from "./lean-direct-proof-review-normalise.ts";
import { readChecks, trackedAt } from "./lean-direct-proof-review-tree.ts";
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { REPEAT_BOUND_NAME } from "./review-repeat-detector.ts";
import { redactSecrets } from "./secret-patterns.ts";
import type { BoundedBound } from "./spawn-repeat-bound.ts";
import type { DispatchResult } from "./types.ts";

/** How many kept findings one reason line discloses. The run path bounds its disclosure by
 *  clipping (`DISCLOSURE_MAX`); this arm bounds it by COUNT, because it has to say what it
 *  dropped and a clipped row list cannot. */
export const BOUND_END_DISCLOSURE_ROWS = 5;

/** The whole KEPT clause's ceiling, characters — the bound that makes the arm's reason short. */
const BOUND_END_DISCLOSURE_MAX = 1200;

/** The bounded reply window used by the salvage reader and its regression. */
export const BOUND_END_REPLY_MAX = PROOF_SALVAGE_MAX;

/** Reviewer text is untrusted: redact before it reaches a reason, record or handback. */
const redactSalvage = (text: string): string => redactSecrets(text).text;

/** How many prose-stated lines the reason discloses. The bounded window is read, but the reason stays
 *  bounded; `+K more` says what the handback cannot list. */
export const BOUND_END_DISCLOSURE_STATED_ROWS = PROOF_SALVAGE_STATED_ROWS;

/** The bounds whose end salvages into a disclose-only `done` (#2996): every bound that ends the
 *  child while it is still WORKING — it had found things and never got to report them.
 *
 *  `token-budget` is deliberately NOT here. Crossing the seat's cumulative token ceiling is what
 *  the step's turns/tokens levers mean, and `budget` is the cap the host reads; so is a stop the
 *  step's own clock or budget produced. Reading either as a completed review would take a budget
 *  breach off the record, and that is the one fact #2943 AC4 put the counters there for. */
const BOUND_END_DONE_BOUNDS: readonly BoundedBound[] = [
  REPEAT_BOUND_NAME,
  "child-bound",
  "inactivity",
  "tool-inactivity",
  "no-progress",
  "stall",
];

/** Does this bound's end salvage to `done`, or stay `incomplete`? An unknown name — a record no
 *  bound ever stamps — stays `incomplete`: silence is never a pass. */
export function boundEndIsDone(bound: BoundedBound | undefined): boolean {
  return bound !== undefined && BOUND_END_DONE_BOUNDS.includes(bound);
}

/** What the ended child left that the step's record, counters and disclosure can still carry. */
export interface BoundEndKept {
  /** Every finding-shaped line the reply carried — the step's `findings` count. */
  total: number;
  /** The grammar-valid findings, as tree-relative paths — what the record is written from. */
  stated: ProofFinding[];
  /** The check files read out of the scratch tree, by path. */
  laid: ReadonlyMap<string, Buffer>;
  /** The check files whose bytes are NOT verified against the head tree — which, because a salvage
   *   runs nothing, is every check file it read (#3017 AC3). The step names these paths so a reader
   *   of the record cannot take a laid check for a check the head holds. */
  laidPaths: string[];
  /** The normalisation notes the disclosure and the reason line carry. */
  normalised: (ProofNormalised | undefined)[];
  /** The kept findings judged as never-run, so they are DISCLOSED and never counted as proven.
   *   `notRun` is what makes that structural: `blockingOf` asks `verdict.proven` and the severity,
   *   and a never-run check is not proven. */
  judged: Judged[];
  /** The rows the handback discloses. Non-budget stops use the durable finding set; budget stops
   *   retain every valid finding, while the reason's KEPT clause remains a bounded disclosure. */
  rows: string[];
  /** The grammar-valid findings the clause shows — the kept count every done decision takes its
   *   shape from (`rows` is a disclosure, so it is bounded, and a cap is a rule about DISPLAY). */
  keptCount: number;
  /** Whether this stopped arm retains prose-stated rows for its bounded handback disclosure. */
  preserveSalvage?: boolean;
  /** Why the findings were never judged, naming the bound. */
  unjudged: { verdict: string; why: string };
  /** The CLAIMED row for the reason, neutralised and labelled once (#3017 AC4): what the ended
   *   reviewer's last words asserted, when its reply filed no finding-shaped line at all. Such a
   *   reply may open with "Review complete" and name check files the head tree does not hold, and
   *   quoting those words as the reason is how a bound-end read as a review that answered — so they
   *   are handed over labelled, and the step's reason and message render the SAME row. */
  claimRows: string[];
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
    /** Budget stops retain prose-stated rows as well as grammar-valid findings. */
    preserveRows?: boolean;
  },
): Promise<BoundEndKept> {
  const bound = String(child.result.boundedPartial?.bound);
  const budgetStop =
    child.preserveRows === true || child.result.boundedPartial?.bound === "token-budget";
  // Read every retained assistant turn: an early finding is evidence even when a later
  // bound ends the child and the final reply contains only prose.
  const retained = child.result.salvageText || child.result.text || "";
  const truncated = child.result.salvageTruncated === true || retained.length > PROOF_SALVAGE_MAX;
  const reply = proofSalvageText(retained);
  const read = proofReplyEvidence(reply);
  const statedLines = read.stated.map(redactSalvage);
  const normalised =
    read.normalised === undefined
      ? undefined
      : { ...read.normalised, skipped: read.normalised.skipped.map(redactSalvage) };
  // CRITICAL first, then the reviewer's own order — the ordering the run path applies before it
  // caps by index, so the cap never skips the most serious findings of an ended review.
  const all = read.valid
    .map((f) => ({ ...treeRelative(child.scratch, f), claim: redactSalvage(f.claim) }))
    .sort((a, b) => PROOF_SEVERITIES.indexOf(a.severity) - PROOF_SEVERITIES.indexOf(b.severity));
  // Keep the established valid-finding cap for the durable record. The input window bounds the
  // work; overflow stays in `total` and the disclosure rather than becoming an unbounded record.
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
  const laidPaths = [...laid.keys()];
  // The CLAIMED row, for the one reply that needs it (#3017 AC4): the one that filed no
  // finding-shaped line at all. Decided on the SAME reader's shaped count — `proofReplyEvidence`
  // exempts a lone denial line, and a bound-ended reply's closing prose beside the done sentinel can
  // read as that denial — so a reply whose only "evidence" is its own claim is what gets labelled.
  const claimRows = read.shaped === 0 ? claimRowsFor(reply, laidPaths.length) : [];
  const judged: Judged[] = stated.map((finding) => ({
    finding,
    verdict: {
      proven: false,
      notRun: true,
      why: `ended by the ${bound} bound before its check ran`,
    },
  }));
  // The durable fields read off `stated`; a budget stop's handback rows additionally use `all`, so
  // no filed valid finding disappears from AC2's disclosure.
  return {
    total: read.shaped,
    stated,
    laid,
    laidPaths,
    rows: [
      ...boundEndSalvageRows(budgetStop ? all : stated),
      ...(budgetStop
        ? statedLines
            .slice(0, BOUND_END_DISCLOSURE_STATED_ROWS)
            .map((line) => neutraliseEvidence(line))
        : []),
    ],
    keptCount: stated.length,
    judged,
    normalised: [
      normalised,
      // The rows are capped at the source, with the dropped count carried in the SAME row so the
      // existing disclosure form renders it: `normalisedNote` joins `skipped` with ` / ` verbatim.
      {
        kinds: [],
        skipped:
          read.stated.length <= BOUND_END_DISCLOSURE_STATED_ROWS
            ? statedLines
            : [
                ...statedLines.slice(0, BOUND_END_DISCLOSURE_STATED_ROWS),
                `+${String(statedLines.length - BOUND_END_DISCLOSURE_STATED_ROWS)} more prose-stated lines`,
              ],
      },
      {
        kinds: [],
        skipped: truncated ? ["salvage input truncated; counts cover the retained window"] : [],
      },
    ],
    preserveSalvage: budgetStop,
    unjudged: {
      verdict: "not-checked",
      why: `ended by the ${bound} bound`,
    },
    claimRows,
  };
}

/** How many unverified check paths one reason clause names. */
const UNVERIFIED_ROWS = 4;

/**
 * The reason's clause for the check files a salvage read but never verified (#3017 AC3): the paths,
 * up to a few, plus the count of what fell off. Without it a reader of a bound-end's reason has the
 * reviewer's own words about its checks and nothing from the driver saying the head tree was never
 * asked about them — the field shape this issue names, a reply that claims three check files while
 * the head holds none.
 */
export function unverifiedChecksClause(paths: readonly string[]): string {
  if (paths.length === 0) return "";
  const shown = paths
    .slice(0, UNVERIFIED_ROWS)
    .map((path) => neutraliseEvidence(redactSalvage(path)))
    .join(" / ");
  const dropped = paths.length - UNVERIFIED_ROWS;
  return `; UNVERIFIED-CHECKS: ${shown}${dropped > 0 ? ` / +${String(dropped)} more` : ""} (read from the scratch tree; never run, never checked against the head tree)`;
}

/** How many words of an ended reviewer's last words the claim disclosure quotes — short enough that
 *  the row keeps the arm's own note about what it read, once the shared clip lands. */
const CLAIM_WORDS = 10;

/**
 * The CLAIMED row for an ended reply that filed nothing: its last non-empty line, labelled as the
 * claim it is — the words are display text, free to announce a completed review and name check
 * files no tree holds, so they are handed to the reason as a CLAIM and never as the reason a review
 * has for anything (#3017 AC4). The done sentinel is skipped: it is the grammar's own word, not a
 * claim. Empty when the reply holds nothing but the sentinel, which states no claim to disclose.
 */
function claimRowsFor(text: string | undefined, checks: number): string[] {
  const last = (text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "" && l !== REVIEW_DONE)
    .at(-1);
  if (last === undefined) return [];
  // The arm's note is appended AFTER the neutralisation, whose 160-character clip would otherwise
  // drop it: how many check files were read, and that none ran, is the arm's fact, not the child's.
  const said = neutraliseEvidence(redactSalvage(last.split(/\s+/).slice(0, CLAIM_WORDS).join(" ")));
  const named =
    checks === 0
      ? "nothing was filed and no check file was read"
      : `the review read ${String(checks)} check file(s), none of them run`;
  return [neutraliseEvidence(redactSalvage(`${said} (${named})`))];
}

/** What the handback needs of a kept finding: its severity and its claim, and nothing a verdict
 *  states. The bound-cut review has NO verdicts — every salvaged row is never-run — so a reader of
 *  the reason line has only these two fields to show, and must not be handed a `Judged` it would
 *  have to invent a `proven`/`why` for. */
export type SalvageRow = Pick<ProofFinding, "severity" | "claim">;

/** The kept findings as the handback's rows: severity and claim, clipped per row by the shared
 *  `neutraliseEvidence` bound. Non-budget stops cap their rows and say what fell off; a budget stop
 *  retains every valid finding for AC2. The reason's KEPT clause has its own row cap, because a reason
 *  is read at a terminal — the point where two ceilings are one fact, not two. */
export function boundEndSalvageRows(rows: readonly SalvageRow[]): string[] {
  return rows.map(({ severity, claim }) =>
    neutraliseEvidence(`${severity} ${redactSalvage(claim)}`),
  );
}

/**
 * The bound end's disclosure — the kept findings, at most `BOUND_END_DISCLOSURE_ROWS` of them,
 * plus one `+K more` clause for what the reply filed past them. Each row is neutralised on its
 * own (one long claim cannot push the rest off) and the whole clause is then clipped, so the
 * reason this arm returns has a bounded length whatever the child's retained reply held.
 */
export function boundEndDisclosure(
  judged: readonly Judged[],
  bound: string,
  total = judged.length,
): string {
  if (judged.length === 0) return "";
  const shown = judged.slice(0, BOUND_END_DISCLOSURE_ROWS);
  const rows = shown
    .map(
      ({ finding: f }) =>
        `${f.severity} unproven (ended by the ${bound} bound): ${redactSalvage(f.claim)} (${redactSalvage(f.check)})`,
    )
    .map(neutraliseEvidence)
    .join(" / ");
  // The count is of what the CLAUSE shows, not of what a cap would have dropped: at or under the
  // row cap there is nothing to say, and `+0 more` on a two-finding review is a lie about a drop.
  const dropped = Math.max(0, total - shown.length);
  return `; KEPT: ${(dropped <= 0 ? rows : `${rows} / +${String(dropped)} more`).slice(
    0,
    BOUND_END_DISCLOSURE_MAX,
  )}`;
}
