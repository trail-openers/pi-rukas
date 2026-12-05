/**
 * lean-refusal-fields — the two record fields a refusal and a report add to a lean step's outcome, and the
 * rules that hold them. A leaf: `lean/state-outcome.ts` reads it while the record is being validated.
 */

/** What became of `needs-human-attention`, on the issue and on the run's PR when it opened one. */
export const ATTENTION_OUTCOMES = ["applied", "failed", "issue-closed"] as const;
export type AttentionOutcome = (typeof ATTENTION_OUTCOMES)[number];

export interface RefusalFields {
  /** `ready`/`specify` only, on a refusal: sha256 of the ticket text it judged (`lean-refusal.ts`). */
  refusedText?: string;
  /** `handback`/`decline` only, on the forge channel: whether the attention label arrived. */
  attention?: AttentionOutcome;
  /** `handback` only: why the run's own words may not be published. The comment or the host's body says this
   * in their place, and so does `failure.message`. */
  withheld?: string;
}

const isDigest = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const isAttention = (v: unknown): v is AttentionOutcome => ATTENTION_OUTCOMES.some((a) => a === v);

export const REFUSAL_RULES = {
  refusedText: (v: unknown) =>
    isDigest(v) ? undefined : "outcome refusedText must be a 64-hex sha256",
  withheld: (v: unknown) =>
    typeof v === "string" ? undefined : "outcome withheld must be a string",
  attention: (v: unknown) =>
    isAttention(v)
      ? undefined
      : `outcome attention must be one of ${ATTENTION_OUTCOMES.join(" | ")}`,
};

/** The two fields rebuilt on load, each only when it holds its rule. */
export function refusalFields(oc: Record<string, unknown>): RefusalFields {
  return {
    ...(isDigest(oc.refusedText) ? { refusedText: oc.refusedText } : {}),
    ...(isAttention(oc.attention) ? { attention: oc.attention } : {}),
    ...(typeof oc.withheld === "string" ? { withheld: oc.withheld } : {}),
  };
}
