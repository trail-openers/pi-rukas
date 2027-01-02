/**
 * lean-direct-unproven — durable disclosure for a proof finding its check did not prove.
 *
 * The review reason is a bounded display line. These rows are kept separately so a PR comment,
 * handback or result can print the finding without mining that line. A row deliberately keeps the
 * reviewer's complete claim and the verdict's complete reason: clipping either would hide the very
 * evidence the disclosure exists to carry. Text is made inert only when it is rendered.
 */
import { inert } from "./lean-derive-inert.ts";
import type { ProofFinding, ProofSeverity } from "./lean-direct-proof-review-checks.ts";
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import { WITHHELD } from "./lean-public-words.ts";
import type { LeanState } from "./lean/state.ts";
import { publicTextRefusal } from "./public-hygiene-text.ts";

/** One finding whose check did not establish it, as the review recorded it. */
export interface DirectUnprovenFinding {
  severity: ProofSeverity;
  /** The reviewer's complete claim. */
  claim: string;
  /** The check whose result did not prove the claim. */
  check: string;
  /** Why that result was not proof. */
  why: string;
}

const SEVERITIES: readonly ProofSeverity[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

/** Validate the durable rows without silently dropping a malformed disclosure on load. */
export function directUnprovenProblem(value: unknown): string | undefined {
  if (!Array.isArray(value)) return "outcome directUnproven must be an array";
  for (const [i, row] of value.entries()) {
    if (typeof row !== "object" || row === null || Array.isArray(row))
      return `outcome directUnproven row ${String(i)} must be an object`;
    const r = row as Record<string, unknown>;
    if (typeof r.severity !== "string" || !SEVERITIES.includes(r.severity as ProofSeverity))
      return `outcome directUnproven row ${String(i)} has an unknown severity`;
    for (const field of ["claim", "check", "why"] as const)
      if (typeof r[field] !== "string" || (r[field] as string).trim() === "")
        return `outcome directUnproven row ${String(i)} ${field} must be a non-empty string`;
  }
  return undefined;
}

/** Rebuild only the rows the record admitted, without carrying child-authored extras. */
export function directUnprovenField(
  oc: Record<string, unknown>,
  state: LeanState | undefined,
): { directUnproven?: DirectUnprovenFinding[] } {
  if (state !== "review" || directUnprovenProblem(oc.directUnproven) !== undefined) return {};
  const rows = oc.directUnproven as DirectUnprovenFinding[];
  return rows.length === 0
    ? {}
    : {
        directUnproven: rows.map((row) => ({
          severity: row.severity,
          claim: row.claim,
          check: row.check,
          why: row.why,
        })),
      };
}

function rowOf({ finding: f, verdict: v }: Judged): DirectUnprovenFinding {
  return { severity: f.severity, claim: f.claim, check: f.check, why: v.why };
}

/** Review rows may be rebuilt as plain records; match finding contents, not object identity. */
function sameFinding(a: ProofFinding, b: ProofFinding): boolean {
  return (
    a === b ||
    (a.severity === b.severity &&
      a.check === b.check &&
      a.command === b.command &&
      a.claim === b.claim &&
      a.reviewerCommand === b.reviewerCommand &&
      a.checkText === b.checkText)
  );
}

/**
 * The unproven rows from a review's running state. Findings that never reached a verdict are included
 * too, with the review's own reason for not running their checks.
 */
export function unprovenRows(
  judged: readonly Judged[],
  stated: readonly ProofFinding[] = [],
  unjudged?: { why: string },
  fallbackWhy = "not reached: the review stopped before this check ran",
): DirectUnprovenFinding[] {
  const rows = judged.filter((j) => !j.verdict.proven).map(rowOf);
  for (const finding of stated)
    if (!judged.some((j) => sameFinding(j.finding, finding)))
      rows.push({
        severity: finding.severity,
        claim: finding.claim,
        check: finding.check,
        why: unjudged?.why ?? fallbackWhy,
      });
  return rows;
}

/** The outcome field for one review arm; absent when every stated finding was proven.
 * `disclosureFindings` retains findings past a salvage cap without putting them in the proof record. */
export function unprovenOutcomeField(
  state: {
    judged: readonly Judged[];
    stated: readonly ProofFinding[];
    disclosureFindings?: readonly ProofFinding[];
    unjudged?: { why: string };
  },
  fallbackWhy?: string,
): { directUnproven?: DirectUnprovenFinding[] } {
  const rows = unprovenRows(
    state.judged,
    state.disclosureFindings ?? state.stated,
    state.unjudged,
    fallbackWhy,
  );
  return rows.length === 0 ? {} : { directUnproven: rows };
}

/** One row in a person-facing disclosure. The words NOT PROVEN are intentional: an unproven finding
 * is a lead for a person, not a fault the driver established. */
export function unprovenRow(row: DirectUnprovenFinding): string {
  return `${row.severity} unproven (NOT PROVEN; not an established fault; check did not count as proof: ${row.why}): ${row.claim} (${row.check})`;
}

/** Render one row for a public or host channel. Judge the reviewer's text BEFORE `inert` can
 * change its spelling; an unsafe row is withheld as a whole, never reproduced through another
 * output channel. */
export function publicUnprovenRow(row: DirectUnprovenFinding): string {
  const text = unprovenRow(row);
  try {
    return publicTextRefusal("unproven review finding", text) === undefined
      ? inert(text)
      : WITHHELD;
  } catch {
    // An unreadable check is not a clean one.
    return WITHHELD;
  }
}

/** The complete disclosure, or an empty string when the review proved everything it stated. */
export function unprovenDisclosure(rows: readonly DirectUnprovenFinding[]): string {
  if (rows.length === 0) return "";
  return [
    "Unproven review findings — these are NOT PROVEN and are not established faults:",
    ...rows.map((row) => `- ${publicUnprovenRow(row)}`),
  ].join("\n");
}
