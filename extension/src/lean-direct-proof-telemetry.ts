/**
 * lean-direct-proof-telemetry — what one direct proof review says about itself (#2751,
 * #2943 AC4).
 *
 * The step's reason line is read by a bench, by the handback comment and, since #2943, by a
 * host that wants to know whether the reviewer found anything at all. All three read the same
 * `judged` rows, so all three live in one module: the `findings=N proven=P …` tail, the typed
 * numeric counts beside it, and the `DISCLOSED:` list under them. Keeping the counts and the
 * prose in one reader is the point — a reason line that gets reworded and typed fields that
 * quietly disagree about one review is the two-channels-one-story defect
 * `lens-review-child-failure.ts` names for provider refusals.
 *
 * Split out of `lean-direct-proof-review.ts` along that seam (AGENTS.md §12: split, never
 * compress). It reads the verdicts and files and never the reverse: the step owns the run,
 * this owns the sentence about it.
 */

import { neutraliseEvidence } from "./comment-evidence.ts";
import { inert } from "./lean-derive-inert.ts";
import type { ProofFinding, ProofVerdict } from "./lean-direct-proof-review-checks.ts";
import { publicUnprovenRow } from "./lean-direct-unproven.ts";
import { WITHHELD } from "./lean-public-words.ts";
import { publicTextRefusal } from "./public-hygiene-text.ts";

/** How much of the findings' disclosure one reason line carries. */
const DISCLOSURE_MAX = 1500;

/** One finding and what its checks said about it. */
export type Judged = { finding: ProofFinding; verdict: ProofVerdict };

/** A head-red finding the base run made a regression. */
const isRegression = (j: Judged): boolean => j.verdict.proven && j.verdict.regression === true;

/** The record a bench reads off every arm's reason. */
export function telemetry(judged: readonly Judged[], total: number): string {
  const proven = judged.filter((j) => j.verdict.proven);
  const regressions = proven.filter(isRegression);
  const redAtBase = proven.filter((j) => j.verdict.regression === false);
  const critical = regressions.filter((j) => j.finding.severity === "CRITICAL");
  return `findings=${String(total)} proven=${String(proven.length)} provenRegression=${String(regressions.length)} redAtBase=${String(redAtBase.length)} provenCritical=${String(critical.length)} selfReview=true`;
}

/**
 * #2943 AC4 — the same three counts the reason line spells out, as fields on the outcome:
 * `findings` is what the reviewer filed, `proven` what its checks proved, and `unproven` the
 * complement (a refused check and an over-cap check both count as unproven, exactly as the
 * disclosure lists them). Zeroes, not absence, for a reviewer that ran out of budget having
 * filed nothing — which is the fact the field evidence in #2943 needed a host to be able to see.
 */
export function proofCounts(judged: readonly Judged[], total: number) {
  const proven = judged.filter((j) => j.verdict.proven).length;
  return { findings: total, proven, unproven: Math.max(0, total - proven) };
}

/** One finding and what its check proved, as one line of the reviewer's own words. */
function findingRow({ finding: f, verdict: v }: Judged): string {
  const what = `${f.claim} (${f.check})`;
  if (!v.proven) return `${f.severity} unproven (${v.why}): ${what}`;
  const rated = v.listed === true ? `${f.severity} (rare, listed)` : f.severity;
  if (v.regression === true) return `${rated} proven regression: ${what}`;
  if (v.regression === false) return `${rated} red at base too: ${what}`;
  return `${rated} proven at the head, base unread (${v.why}): ${what}`;
}

/** The structured rows a review records for its blocking findings. The hand-back applies the
 *  shared evidence neutralisation when it renders them, so the record and the reason cannot diverge. */
export function findingRows(judged: readonly Judged[]): string[] {
  return judged.map(findingRow);
}

function unprovenRowOf(j: Judged) {
  return {
    severity: j.finding.severity,
    claim: j.finding.claim,
    check: j.finding.check,
    why: j.verdict.why,
  };
}

/** What a merging change's review found, as a PR comment; `""` for nothing. The rows are model text
 *  on a public page, so each is made {@link inert}: secrets, markup, markers and mentions. */
export function findingsComment(judged: readonly Judged[]): string {
  if (judged.length === 0) return "";
  const rows = judged.map((j) =>
    j.verdict.proven ? `- ${inert(findingRow(j))}` : `- ${publicUnprovenRow(unprovenRowOf(j))}`,
  );
  const heading = judged.some((j) => !j.verdict.proven)
    ? "The review found these. Unproven findings are NOT PROVEN, not established faults. None of them holds the change."
    : "The review found these. None of them holds the change.";
  return [heading, "", ...rows].join("\n");
}

/** The per-finding disclosure under the counts, clipped per row so one long claim cannot
 *  push the rest off the line. */
export function disclosure(judged: readonly Judged[]): string {
  if (judged.length === 0) return "";
  const rows = judged.map((j) => {
    const row = neutraliseEvidence(findingRow(j));
    if (j.verdict.proven) return row;
    try {
      // Keep the established reason format; the full NOT PROVEN wording belongs to the durable
      // disclosure and PR comment. Use the public renderer as a safety check, then withhold if
      // either its normalized form or this row was refused.
      if (publicUnprovenRow(unprovenRowOf(j)) === WITHHELD) return WITHHELD;
      return publicTextRefusal("unproven review finding", row) === undefined ? row : WITHHELD;
    } catch {
      return WITHHELD;
    }
  });
  // Each row is neutralised (and clipped) on its own, so one long claim cannot push the rest off.
  return `; DISCLOSED: ${rows.join(" / ").slice(0, DISCLOSURE_MAX)}`;
}
