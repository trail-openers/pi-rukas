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
import { WITHHELD, publicWords } from "./lean-public-words.ts";
import type { LeanState } from "./lean/state.ts";
import { publicTextRefusal } from "./public-hygiene-text.ts";

/** One finding whose check did not establish it, as the review recorded it. */
export interface DirectUnprovenFinding {
  severity: ProofSeverity;
  /** The reviewer's complete claim. */
  claim: string;
  /** The check whose result did not prove the claim. */
  check: string;
  /** The verdict's complete reason. */
  why: string;
}

/** A later proven verdict uses the same identity fields to retire an earlier disclosure. */
export type DirectProvenFinding = DirectUnprovenFinding;

const SEVERITIES: readonly ProofSeverity[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

function directRowsProblem(
  value: unknown,
  field: "directUnproven" | "directProven",
): string | undefined {
  if (!Array.isArray(value)) return `outcome ${field} must be an array`;
  for (const [i, row] of value.entries()) {
    if (typeof row !== "object" || row === null || Array.isArray(row))
      return `outcome ${field} row ${String(i)} must be an object`;
    const r = row as Record<string, unknown>;
    if (typeof r.severity !== "string" || !SEVERITIES.includes(r.severity as ProofSeverity))
      return `outcome ${field} row ${String(i)} has an unknown severity`;
    for (const name of ["claim", "check", "why"] as const)
      if (typeof r[name] !== "string" || (r[name] as string).trim() === "")
        return `outcome ${field} row ${String(i)} ${name} must be a non-empty string`;
  }
  return undefined;
}

/** Validate the durable rows without silently dropping a malformed disclosure on load. */
export function directUnprovenProblem(value: unknown): string | undefined {
  return directRowsProblem(value, "directUnproven");
}

/** Validate the proven identities retained for reconciliation across repair reviews. */
export function directProvenProblem(value: unknown): string | undefined {
  return directRowsProblem(value, "directProven");
}

/** Rebuild only the rows the record admitted, without carrying child-authored extras. */
function directRowsField(
  oc: Record<string, unknown>,
  state: LeanState | undefined,
  field: "directUnproven" | "directProven",
): { directUnproven?: DirectUnprovenFinding[]; directProven?: DirectProvenFinding[] } {
  if (state !== "review") return {};
  const problem =
    field === "directUnproven" ? directUnprovenProblem(oc[field]) : directProvenProblem(oc[field]);
  if (problem !== undefined) return {};
  const rows = oc[field] as DirectUnprovenFinding[];
  // Keep an explicitly empty array: it is the tombstone that clears rows saved by an earlier
  // attempt of the same review step. Dropping it would resurrect those rows from `progress`.
  if (rows.length === 0)
    return field === "directUnproven" ? { directUnproven: [] } : { directProven: [] };
  const rebuilt = rows.map((row) => ({
    severity: row.severity,
    claim: row.claim,
    check: row.check,
    why: row.why,
  }));
  return field === "directUnproven" ? { directUnproven: rebuilt } : { directProven: rebuilt };
}

export function directUnprovenField(
  oc: Record<string, unknown>,
  state: LeanState | undefined,
): { directUnproven?: DirectUnprovenFinding[] } {
  return directRowsField(oc, state, "directUnproven");
}

export function directProvenField(
  oc: Record<string, unknown>,
  state: LeanState | undefined,
): { directProven?: DirectProvenFinding[] } {
  return directRowsField(oc, state, "directProven");
}

function reasonOr(why: string | undefined, fallback: string): string {
  return why !== undefined && why.trim() !== "" ? why : fallback;
}

function rowOf({ finding: f, verdict: v }: Judged): DirectUnprovenFinding {
  return {
    severity: f.severity,
    claim: f.claim,
    check: f.check,
    why: reasonOr(v.why, "the review did not record why the check did not count"),
  };
}

/** Proven rows are durable identities, not another disclosure of an established fault. */
export function provenRows(judged: readonly Judged[]): DirectProvenFinding[] {
  return judged.filter((j) => j.verdict.proven).map(rowOf);
}

/** A later review settles the same claim and check, even if its severity or verdict reason changed. */
export function sameFindingIdentity(
  a: Pick<DirectUnprovenFinding, "claim" | "check">,
  b: Pick<DirectUnprovenFinding, "claim" | "check">,
): boolean {
  return a.claim === b.claim && a.check === b.check;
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
  const rows: DirectUnprovenFinding[] = [];
  for (const judgedRow of judged) {
    if (judgedRow.verdict.proven) continue;
    const row = rowOf(judgedRow);
    const at = rows.findIndex((existing) => sameFindingIdentity(existing, row));
    if (at < 0) rows.push(row);
    else rows[at] = row;
  }
  for (const finding of stated)
    if (!judged.some((j) => sameFindingIdentity(j.finding, finding)))
      rows.push({
        severity: finding.severity,
        claim: finding.claim,
        check: finding.check,
        why: reasonOr(
          unjudged?.why,
          reasonOr(fallbackWhy, "not reached: the review stopped before this check ran"),
        ),
      });
  const proven = provenRows(judged);
  return rows.filter((row) => !proven.some((p) => sameFindingIdentity(row, p)));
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
): { directUnproven?: DirectUnprovenFinding[]; directProven?: DirectProvenFinding[] } {
  const rows = unprovenRows(
    state.judged,
    state.disclosureFindings ?? state.stated,
    state.unjudged,
    fallbackWhy,
  );
  const proven = provenRows(state.judged);
  return {
    ...(rows.length === 0 ? {} : { directUnproven: rows }),
    ...(proven.length === 0 ? {} : { directProven: proven }),
  };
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
    if (publicTextRefusal("unproven review finding", text) !== undefined) return WITHHELD;
    const rendered = inert(text);
    // `inert` removes format characters and flattens whitespace. Check those final bytes too:
    // a denied term can become visible only after that normalization.
    return publicTextRefusal("unproven review finding", rendered) === undefined
      ? rendered
      : WITHHELD;
  } catch {
    // An unreadable check is not a clean one.
    return WITHHELD;
  }
}

/** Normalize host-facing text and recheck any unproven disclosure after path rewriting. */
export function publicUnprovenWords(text: string, repoRoot?: string): string {
  try {
    const shown = publicWords(text, repoRoot);
    if (!shown.includes("NOT PROVEN") && !shown.includes("Unproven review findings")) return shown;
    return publicTextRefusal("unproven review finding", shown) === undefined ? shown : WITHHELD;
  } catch {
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
