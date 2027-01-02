/**
 * lean-direct-unproven — durable disclosure for a proof finding its check did not prove.
 *
 * The review reason is a bounded display line. These rows are kept separately so a PR comment,
 * handback or result can print the finding without mining that line. A row deliberately keeps the
 * reviewer's complete claim and the verdict's complete reason: clipping either would hide the very
 * evidence the disclosure exists to carry. Text is made inert only when it is rendered.
 */
import { inert, plain } from "./lean-derive-inert.ts";
import type { ProofFinding, ProofSeverity } from "./lean-direct-proof-review-checks.ts";
import type { Judged } from "./lean-direct-proof-telemetry.ts";
import { WITHHELD, publicWords } from "./lean-public-words.ts";
import type { LeanState } from "./lean/state.ts";
import { publicTextRefusal } from "./public-hygiene-text.ts";
import { redactSecrets } from "./secret-patterns.ts";

/** One finding whose check did not establish it, as the review recorded it. */
export interface DirectUnprovenFinding {
  severity: ProofSeverity;
  /** The reviewer's complete claim. */
  claim: string;
  /** The check whose result did not prove the claim. */
  check: string;
  /** The verdict's complete reason. */
  why: string;
  /** The command distinguishes findings that happen to share a claim and check path. */
  command?: string;
  /** Check bytes distinguish re-checks of the same claim and command. */
  checkText?: string;
  /** Position within one review, so repeated identical findings remain separate rows. */
  occurrence?: number;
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
    for (const name of ["command", "checkText"] as const)
      if (r[name] !== undefined && typeof r[name] !== "string")
        return `outcome ${field} row ${String(i)} ${name} must be a string`;
    if (
      r.occurrence !== undefined &&
      (typeof r.occurrence !== "number" || !Number.isInteger(r.occurrence) || r.occurrence < 0)
    )
      return `outcome ${field} row ${String(i)} occurrence must be a non-negative integer`;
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
    ...(row.command === undefined ? {} : { command: row.command }),
    ...(row.checkText === undefined ? {} : { checkText: row.checkText }),
    ...(row.occurrence === undefined ? {} : { occurrence: row.occurrence }),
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

type FindingIdentity = Partial<DirectUnprovenFinding> &
  Pick<DirectUnprovenFinding, "claim" | "check">;

const identityText = (text: string): string => plain(text);

function sameOptional(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return identityText(a) === identityText(b);
}

/** Full identity within one review: command, check bytes and occurrence stay distinct. */
export function sameFindingIdentity(a: FindingIdentity, b: FindingIdentity): boolean {
  if (identityText(a.claim) !== identityText(b.claim)) return false;
  if (identityText(a.check) !== identityText(b.check)) return false;
  if (a.severity !== undefined && b.severity !== undefined && a.severity !== b.severity)
    return false;
  if (!sameOptional(a.command, b.command) || !sameOptional(a.checkText, b.checkText)) return false;
  return a.occurrence === undefined && b.occurrence === undefined
    ? true
    : a.occurrence === b.occurrence;
}

/** Cross-review identity deliberately ignores severity and occurrence, but never a different command. */
export function sameFindingAcrossReviews(a: FindingIdentity, b: FindingIdentity): boolean {
  if (identityText(a.claim) !== identityText(b.claim)) return false;
  if (identityText(a.check) !== identityText(b.check)) return false;
  if (!sameOptional(a.command, b.command) || !sameOptional(a.checkText, b.checkText)) return false;
  return true;
}

/** A later row replaces the same occurrence, while duplicate occurrences in one group survive. */
export function sameFindingVersion(a: FindingIdentity, b: FindingIdentity): boolean {
  if (a.occurrence !== undefined && b.occurrence !== undefined && a.occurrence !== b.occurrence)
    return false;
  return sameFindingAcrossReviews(a, b);
}

export function retireUnprovenRows(
  rows: readonly DirectUnprovenFinding[],
  proven: readonly DirectProvenFinding[],
): DirectUnprovenFinding[] {
  return rows.filter((row) => !proven.some((p) => sameFindingAcrossReviews(row, p)));
}

/** Replace earlier occurrences as a group, without collapsing duplicates within the new group. */
export function putUnprovenGroup(
  rows: readonly DirectUnprovenFinding[],
  recorded: readonly DirectUnprovenFinding[],
): DirectUnprovenFinding[] {
  return [
    ...rows.filter((existing) => !recorded.some((row) => sameFindingVersion(existing, row))),
    ...recorded,
  ];
}

export function rowOf({ finding: f, verdict: v }: Judged): DirectUnprovenFinding {
  return {
    severity: f.severity,
    claim: f.claim,
    check: f.check,
    why: reasonOr(v.why, "the review did not record why the check did not count"),
    ...(f.command === undefined ? {} : { command: f.command }),
    ...(f.checkText === undefined ? {} : { checkText: f.checkText }),
  };
}

function statedRow(finding: ProofFinding, why: string, occurrence: number): DirectUnprovenFinding {
  return {
    severity: finding.severity,
    claim: finding.claim,
    check: finding.check,
    why,
    command: finding.command,
    ...(finding.checkText === undefined ? {} : { checkText: finding.checkText }),
    occurrence,
  };
}

/** Proven rows are durable identities, not another disclosure of an established fault. */
export function provenRows(judged: readonly Judged[]): DirectProvenFinding[] {
  return judged.flatMap((j, occurrence) => (j.verdict.proven ? [{ ...rowOf(j), occurrence }] : []));
}

/** Match a verdict to its stated occurrence without using claim/check alone. */
function sameProofFinding(a: ProofFinding, b: ProofFinding): boolean {
  return sameFindingIdentity(a, b);
}

function sameProofReviewFinding(a: ProofFinding, b: ProofFinding): boolean {
  return (
    identityText(a.claim) === identityText(b.claim) &&
    identityText(a.check) === identityText(b.check) &&
    identityText(a.command) === identityText(b.command)
  );
}

/**
 * The unproven rows from a review's running state. Every stated occurrence is visited once; a verdict
 * is consumed once, so duplicate claims and different commands cannot erase one another.
 */
export function unprovenRows(
  judged: readonly Judged[],
  stated: readonly ProofFinding[] = [],
  unjudged?: { why: string },
  fallbackWhy = "not reached: the review stopped before this check ran",
): DirectUnprovenFinding[] {
  const remaining = judged.map((entry, index) => ({ entry, index }));
  const rows: DirectUnprovenFinding[] = [];
  const take = (predicate: (entry: Judged) => boolean) => {
    const at = remaining.findIndex(({ entry }) => predicate(entry));
    return at < 0 ? undefined : remaining.splice(at, 1)[0];
  };
  for (const [occurrence, finding] of stated.entries()) {
    const match =
      take((entry) => sameProofFinding(entry.finding, finding)) ??
      take((entry) => sameProofReviewFinding(entry.finding, finding));
    if (match !== undefined) {
      if (!match.entry.verdict.proven) rows.push({ ...rowOf(match.entry), occurrence });
      continue;
    }
    rows.push(
      statedRow(
        finding,
        reasonOr(
          unjudged?.why,
          reasonOr(fallbackWhy, "not reached: the review stopped before this check ran"),
        ),
        occurrence,
      ),
    );
  }
  // Held findings from an earlier review need not occur in this review's stated list.
  for (const { entry, index } of remaining)
    if (!entry.verdict.proven) rows.push({ ...rowOf(entry), occurrence: stated.length + index });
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

/** Check both the supplied bytes and their invisible-character/whitespace normal form. */
function publicTextUnsafe(text: string): boolean {
  if (publicTextRefusal("unproven review finding", text) !== undefined) return true;
  const normalized = plain(text);
  if (normalized !== text && publicTextRefusal("unproven review finding", normalized) !== undefined)
    return true;
  return false;
}

/** Render one row for a public or host channel. Judge the reviewer's text BEFORE `inert` can
 * change its spelling; an unsafe row is withheld as a whole, never reproduced through another
 * output channel. */
export function publicUnprovenRow(row: DirectUnprovenFinding): string {
  const text = unprovenRow(row);
  try {
    if (publicTextUnsafe(text)) return WITHHELD;
    const rendered = inert(text);
    // Check the final bytes as well: normalization can expose a private address or denied term.
    return publicTextUnsafe(rendered) ? WITHHELD : rendered;
  } catch {
    // An unreadable check is not a clean one.
    return WITHHELD;
  }
}

/** Whether text carries either the bounded or the complete unproven disclosure. */
export function hasUnprovenDisclosure(text: string): boolean {
  return /unproven|DISCLOSED/i.test(text);
}

/** Normalize host-facing text and recheck any unproven disclosure after path rewriting. */
export function publicUnprovenWords(text: string, repoRoot?: string): string {
  try {
    const shown = publicWords(text, repoRoot);
    if (!hasUnprovenDisclosure(shown)) return shown;
    const redacted = redactSecrets(shown).text;
    return publicTextUnsafe(redacted) ? WITHHELD : redacted;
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
