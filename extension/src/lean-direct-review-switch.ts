import { neutraliseEvidence } from "./comment-evidence.ts";
import { directGreenOf } from "./lean-certified-head.ts";
import { leanDirectCertifyEnabled } from "./lean-direct-certify-switch.ts";
import type { DirectMoved } from "./lean-direct-fields.ts";
import { leanDirectLandEnabled } from "./lean-direct-land-switch.ts";
import { BOUND_END_DISCLOSURE_ROWS } from "./lean-direct-proof-review-bound-end.ts";
import { proofFindingRowRecord } from "./lean-direct-proof-review-checks.ts";
import {
  DIRECT_REVIEW_SKIP_ENV,
  type DirectReviewSwitchedOff,
  directReviewSkipDisclosure,
} from "./lean-direct-proof-review-switch.ts";
import { prReadBackReady } from "./lean-pr-read-back.ts";
import { ticketReviewDisclosure } from "./lean-ticket-review.ts";
import { type Step, newestDecided } from "./lean/state.ts";
/**
 * lean-direct-review-switch — the ONE reader of the switch that lets `review` judge a delivered
 * direct head.
 *
 * Every run is direct-only now: the `verify` step that once judged an ordinary head is retired, so a
 * delivered direct head is the only head a run has, and `review` is its proof review. A direct run
 * ends at `handback` after a review verdict unless its certificate is clean and direct landing is on;
 * a finding-only certificate can instead buy one repair round (`lean/machine.ts`).
 */

/** A run whose head came from the direct step: the runs the proof review covers. */
export function isDirectOnlyRun(steps: readonly Step[]): boolean {
  return steps.some((s) => s.state === "direct" && s.outcome?.kind === "delivered");
}

/**
 * A run whose head was adopted instead of built (#2929): the seeded `adopted` verdict is the only
 * outcome that may carry `adoptedHead`, so the record's own shape is the proof of the adoption —
 * never a later step's copy of the field. An adopted run has no `direct` step at all, because the
 * step's handler would reset the worktree and throw the adopted bytes away; the land readers route
 * its head through the SAME certificate and CI rules (`lean-direct-land.ts`), which is why the
 * recognition lives here and not inside the certificate's own readings.
 */
export function isAdoptedRun(steps: readonly Step[]): boolean {
  return steps.some((s) => s.state === "ready" && s.outcome?.kind === "adopted");
}

/** The head the newest decided direct step delivered, or an adoption's seeded head — the run's one head. */
const directHeadOf = (steps: readonly Step[]): string | undefined =>
  newestDecided([...steps], "direct")?.outcome?.directHead ??
  newestDecided([...steps], "ready")?.outcome?.adoptedHead;

/**
 * Where the branch is when that is not the direct head, or `undefined`. `onOrigin` is the head origin
 * answered with, and it decides: what the run recorded is then read only for the gate reading of that very
 * head. Without it the record decides: the head the proof review saved, or the one an ordinary fix wave
 * pushed, which the record names when origin is not read.
 */
function movedOf(steps: readonly Step[], onOrigin?: string): Partial<DirectMoved> | undefined {
  const oc = newestDecided([...steps], "review")?.outcome;
  const direct = directHeadOf(steps);
  const saved = oc?.directMoved;
  if (onOrigin !== undefined && direct !== undefined) {
    if (onOrigin === direct) return undefined;
    return saved?.head === onOrigin ? saved : { head: onOrigin };
  }
  if (saved === undefined) return undefined;
  return saved.head === direct ? undefined : saved;
}

/** The newest head this run's record names for a direct-only run's branch. */
export const directRunHead = (steps: readonly Step[]): string | undefined =>
  movedOf(steps)?.head ?? directHeadOf(steps);

/**
 * Why no head of a direct-only run is verified: the handback's own words for the head it records. The
 * direct gate read the direct head alone, so its green is told only while that is the head.
 */
export function directUnverifiedReason(steps: readonly Step[], onOrigin?: string): string {
  const route = "that route has no frozen contract";
  const unjudged = "no `verify` step judged";
  const moved = movedOf(steps, onOrigin);
  if (moved === undefined)
    return `this head came from the direct step, and ${route}: ${directGreenOf([...steps]) ?? `${unjudged} this head`}`;
  const name = (sha: string | undefined): string =>
    sha === undefined ? "" : ` \`${sha.slice(0, 12)}\``;
  const direct = `the direct step's head${name(directHeadOf(steps))}`;
  const gates = leanDirectCertifyEnabled();
  if (moved.head === undefined)
    return `the fix's head was not recorded, so where origin was not read ${direct} stands in for it, and ${route}: ${unjudged} the fix${gates ? "; no gate of this run read the fix" : ""}`;
  const gate = !gates
    ? ""
    : moved.gate === undefined
      ? `; no gate of this run read${name(moved.head)}`
      : `; a gate read${name(moved.head)} as ${moved.gate}`;
  return `this head is not ${direct}, and ${route}: ${unjudged} this head${gate}`;
}

/** A bound-cut review's reason line, recognised but NOT mined. The form is the review step's: the
 *  disclose-only prefix, then `boundClause`. The prefix is anchored on `disclose-only: the reviewer
 *  was ended by its …` so the clean arm cannot read as a bound cut. The rows the
 *  handback lists are read from the step's own `directSalvage`, never re-parsed out of the reason:
 *  the reason is display text — the KEPT clause is clipped as a whole, and a claim holds `(`/`)` and
 *  `; ` — so a reader of it loses rows the review actually kept. */
const BOUND_CUT =
  /^direct proof review at [0-9a-f]{12}, disclose-only: the reviewer was ended by its (\S+) bound /;

/** The blocking rows a finding-remaining certificate withholds, rendered with the same per-row
 *  neutralisation as the other finding disclosures. */
export function directFindingRows(steps: readonly Step[]): string[] {
  if (!(isDirectOnlyRun(steps) || isAdoptedRun(steps)) || prReadBackReady(steps) === true)
    return [];
  const review = [...steps].reverse().find((s) => s.state === "review" && s.outcome !== undefined);
  const withheld = review?.outcome?.directCertificate?.causes ?? [];
  if (!withheld.includes("finding-remaining")) return [];
  return (review?.outcome?.directFindings ?? []).map((row) =>
    neutraliseEvidence(proofFindingRowRecord(row)),
  );
}

/** The recorded skip arm on a review outcome, without reading the environment again. */
export function directReviewSkipArm(outcome: Step["outcome"]): DirectReviewSwitchedOff | undefined {
  return (
    outcome?.directReviewSwitchedOff ??
    (outcome?.directCertificate?.review?.switchedOff === true
      ? { name: DIRECT_REVIEW_SKIP_ENV, value: "1" as const }
      : undefined)
  );
}

/**
 * The cause a direct-only run's handback states after review decided: the verdict, and why the head
 * is a draft instead of landed. An errored review keeps the causes the log already gives, and so does a
 * PR the forge was read to hold ready: what the run still needs is then what `ci` or `land` said.
 */
export function directReviewCause(
  steps: readonly Step[],
  onOrigin?: string,
  opts: { includeFindingRows?: boolean } = {},
): string | undefined {
  if (!(isDirectOnlyRun(steps) || isAdoptedRun(steps))) return undefined;
  const review = [...steps].reverse().find((s) => s.state === "review" && s.outcome !== undefined);
  const kind = review?.outcome?.kind;
  const skipped = directReviewSkipArm(review?.outcome);
  const reason = review?.outcome?.reason ?? "";
  const withheld = review?.outcome?.directCertificate?.causes ?? [];
  const ticket = newestDecided([...steps], "direct")?.outcome?.ticketReview;
  const ticketNote = ticket === undefined ? "" : ticketReviewDisclosure(ticket);
  const ticketSuffix = ticketNote === "" ? "" : `; ${ticketNote}`;
  if (skipped !== undefined) {
    const ready = prReadBackReady(steps) === true;
    const causeNote = withheld.length === 0 ? "" : `; certificate: ${withheld.join(", ")}`;
    return `${directReviewSkipDisclosure(skipped)}${causeNote}${ticketSuffix}; ${ready ? "the PR is marked ready under the explicit skipped-review landing opt-ins" : "the head stays a draft"}`;
  }
  if (prReadBackReady(steps) === true)
    return steps.some((s) => s.state === "ci" && s.outcome !== undefined)
      ? undefined
      : "review approved the direct head and its PR is marked ready; the run stopped before `ci` judged it";
  // #3425: a review that bought no repair because none could finish in time says so, where a person looks.
  const noRepair = review?.outcome?.directNoRepair;
  const noRepairSuffix = noRepair === undefined ? "" : `; ${noRepair}`;
  const salvageRows = kind === "done" ? (review?.outcome?.directSalvage ?? []) : [];
  const allRows = directFindingRows(steps);
  if (
    withheld.length > 0 &&
    ((leanDirectLandEnabled() && salvageRows.length === 0) ||
      (withheld.includes("finding-remaining") && allRows.length > 0))
  ) {
    const rows = opts.includeFindingRows === false ? [] : allRows;
    const findingNote =
      allRows.length === 0
        ? ""
        : `; ${String(allRows.length)} blocking finding${allRows.length === 1 ? "" : "s"}${rows.length === 0 ? "" : `: ${rows.join(" / ")}`}`;
    return `review's certificate withholds the direct head (${withheld.join(", ")})${findingNote}${noRepairSuffix}${ticketSuffix}; it stays a draft`;
  }
  // #2996: a review the bound ended mid-work is `done`, and it names on its own record the findings
  // the reviewer had reached — `directSalvage`, which nothing but the cut arm writes. The handback
  // says which bound, how many turns it ran, and lists them; the clipped `said=` clause is the
  // child's last message, never the vehicle for the findings it filed. A `done` that carries no rows
  // is not a bound cut, and keeps the ordinary done sentence below.
  const rows = salvageRows;
  // The rows are the step's own, clipped per row by the salvage module when it built them; this
  // reader caps the COUNT and says what fell off, which is the only thing it may decide.
  if (rows.length > 0) {
    const bound = BOUND_CUT.exec(reason)?.[1];
    // The bound is named by the arm that wrote the rows, so a `done` whose reason does not read as a
    // bound cut is not one — no sentence about a bound the step never recorded.
    if (bound !== undefined) {
      const turns = /\bturns=(\d+)/.exec(reason)?.[1] ?? "0";
      const shown = rows.slice(0, BOUND_END_DISCLOSURE_ROWS);
      const dropped = rows.length - shown.length;
      const list =
        dropped > 0 ? `${shown.join("; ")} / +${String(dropped)} more` : shown.join("; ");
      return `review ended at its ${bound} bound after ${turns} turns with ${String(rows.length)} salvaged finding${rows.length === 1 ? "" : "s"}: ${list}${ticketSuffix}; the head stays a draft because ${directUnverifiedReason(steps, onOrigin)}`;
    }
  }
  if (kind === "done")
    return `${movedOf(steps, onOrigin) === undefined ? "review approved the direct head; it" : "review ended done; the shipped head"}${ticketSuffix} stays a draft because ${directUnverifiedReason(steps, onOrigin)}`;
  return undefined;
}
