/**
 * work-driver-intent — the spec shape the intent resolver produces and the
 * cycle state carries. The resolver's parser went with the classic driver; the
 * record it wrote is read by the state schema and the title keeper, so the
 * shape lives here.
 */

/** Why a cycle refused to write code. Machine-readable so the queue can act. */
export type ParkReason =
  | "underspecified"
  | "contradicted-by-code"
  | "already-implemented"
  | "too-large"
  | "premise-unsound"
  | "unresolved-critical-open-point"
  | "blank-issue-body";

export type IntentVerdict = "proceed" | "proceed-with-assumptions" | "park";

/** The driver rules that can change the verdict after the resolver's reply was parsed. */
export const VERDICT_RULES = [
  "complete-spec-override",
  "evidence-contradiction",
  "supporting-contradiction",
  "not-actionable",
  "assumption-promotion",
  "mainline-grounding",
  "open-point-gate",
  "blank-body-gate",
  "spec-artifact-restore",
] as const;
export type VerdictRule = (typeof VERDICT_RULES)[number];

export interface SpecDeliverable {
  id: string;
  description: string;
  paths: string[];
  /**
   * Plan-time no-diff marker: `true` when the deliverable cannot produce a
   * diff by design (repo settings, operator action, etc.) and was explicitly
   * marked with `[no-diff: <evidence>]` in the explore reply.
   * Only the intent resolver (explore role) may set this field.
   */
  noDiff?: boolean;
  /**
   * The evidence string recorded at plan time for a no-diff deliverable
   * (a command, API endpoint, or settings URL). Present only when `noDiff`
   * is true and the evidence was non-empty; absent when the marker was
   * provided without evidence (the marker is then not honoured).
   */
  noDiffEvidence?: string;
}

export interface SpecAssumption {
  text: string;
  basis: string;
}

/** A claim the resolver checked against the code or the world. */
export interface SpecEvidence {
  claim: string;
  source: string;
  verdict: "confirmed" | "contradicted" | "unverifiable";
}

export interface NormalisedSpec {
  intent: string;
  /** The resolver's PR title: a complete phrase, kept only when it fits (work-title.ts). */
  title?: string;
  deliverables: SpecDeliverable[];
  acceptanceCriteria: string[];
  outOfScope: string[];
  assumptions: SpecAssumption[];
  openQuestions: string[];
  /** Blocking Open points lines (flattenIssueText output, unclipped); absent = none. Not resolver questions. */
  openPoints?: string[];
  evidence: SpecEvidence[];
  verdict: IntentVerdict;
  parkReason?: ParkReason;
  /**
   * Whether `parkReason` was read from the reply or synthesised by the parser.
   * `underspecified` is both the null value and a real diagnosis, and a driver
   * rule may override the diagnosis. Only a value the resolver actually stated
   * may license that.
   */
  parkReasonSource?: "parsed" | "default";
  /**
   * Whether the `park` verdict was stated by the resolver or synthesised
   * because no `INTENT-VERDICT` token parsed. A park nobody declared may be
   * refuted by a complete spec; a park the resolver actually declared may not.
   */
  verdictSource?: "parsed" | "default";
  /**
   * The verdict the resolver's reply stated, before any driver rule ran; absent when no
   * verdict token parsed. Recorded so a park the rules produced is told apart from one
   * the resolver declared without reading the rationale prose.
   */
  resolverVerdict?: IntentVerdict;
  /** The rule that last changed `verdict`; absent when no rule changed it. */
  verdictRule?: VerdictRule;
  /** The resolver's own words on why — surfaced verbatim in the handoff. */
  rationale: string;
}
