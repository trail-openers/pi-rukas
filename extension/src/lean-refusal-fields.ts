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
  /** `ready` only, on a `derive` refusal of a DECISION quote: the neutralised quote the reason
   * names the rule for but never carries. No handback or report reader posts it. */
  refusedQuote?: string;
  /** `handback`/`decline` only, on the forge channel: whether the attention label arrived. */
  attention?: AttentionOutcome;
  /** `handback` only: why the run's own words may not be published. The comment or the host's body says this
   * in their place, and so does `failure.message`. */
  withheld?: string;
}

const isDigest = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
// A refused quote is the parser's own `clip(inert(visibleText(…)), 80)` output, so 80 code
// points is its ceiling; the bound is the record's, not a reader's, since nothing posts it.
const QUOTE_MAX = 80;
const isQuote = (v: unknown): v is string => typeof v === "string" && v.length <= QUOTE_MAX;
const isAttention = (v: unknown): v is AttentionOutcome => ATTENTION_OUTCOMES.some((a) => a === v);

export const REFUSAL_RULES = {
  refusedText: (v: unknown) =>
    isDigest(v) ? undefined : "outcome refusedText must be a 64-hex sha256",
  refusedQuote: (v: unknown) =>
    isQuote(v)
      ? undefined
      : `outcome refusedQuote must be a string of at most ${QUOTE_MAX} characters`,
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
    ...(isQuote(oc.refusedQuote) ? { refusedQuote: oc.refusedQuote } : {}),
    ...(isAttention(oc.attention) ? { attention: oc.attention } : {}),
    ...(typeof oc.withheld === "string" ? { withheld: oc.withheld } : {}),
  };
}
