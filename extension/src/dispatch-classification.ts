/**
 * The vocabulary a dispatch outcome is classified with: what the provider's message
 * meant, which failure cause the cycle records, and what an adversarial reviewer
 * returned.
 *
 * Split out of `types.ts` for the AGENTS.md §12 file-size cap; `types.ts`
 * re-exports every name here, so `import … from "./types.ts"` keeps working and
 * there is still one place to look for the dispatch contracts. These are the parts
 * of that surface that are a taxonomy rather than a shape: the 429/spend-cap message
 * readers, the one cause union every classifier shares, and the verdict the
 * adversarial loop parses.
 */

/**
 * #314 — Single source of truth for 429 rate-limit detection.
 *
 * Used by: adversarial.ts (classifyDispatchOutcome), async-jobs.ts
 * (formatSingleReport + startJob lifecycle), work-driver.ts (isRateLimit429).
 *
 * Observed text: "Provider request error: Server requested 86399s retry delay (max: 60s). 429 status code (no body)"
 */
export const RATE_LIMIT_429_PATTERN = /429\s*status|retry delay.*429/i;

/** Check whether a message string indicates a 429 rate-limit. */
export function isRateLimit429Msg(msg: string | undefined): boolean {
  return msg ? RATE_LIMIT_429_PATTERN.test(msg) : false;
}

/**
 * #366 — the seconds the provider asked us to wait.
 *
 * The discriminator between "clears in a minute" and "clears tomorrow" is
 * right there in the message and was never read, so a per-minute token-bucket
 * 429 and a 24-hour quota exhaustion were handled identically: kill the cycle
 * and tell the operator "retrying cannot help". On the observed
 * `"Server requested 86399s retry delay (max: 60s)"` shape, note that the
 * SERVER-requested value is the one that matters — `max:` is Pi's own ceiling
 * and describes what it was willing to wait, not what the provider asked for.
 *
 * Returns undefined when no delay is stated, which keeps the conservative
 * pre-#366 handling for messages we cannot read.
 */
export function parseRetryDelaySeconds(msg: string | undefined): number | undefined {
  if (!msg) return undefined;
  const m = msg.match(/requested\s+(\d+(?:\.\d+)?)\s*s(?:ec(?:onds?)?)?\s+retry\s+delay/i);
  const n = m?.[1] ? Number.parseFloat(m[1]) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Wording that means a spend cap, not a rate limit — waiting will not clear it. */
const SPEND_CAP_PATTERN = /spend (?:cap|limit)|billing|credit balance|quota exceeded for|payment/i;

export function isSpendCapMsg(msg: string | undefined): boolean {
  return msg ? SPEND_CAP_PATTERN.test(msg) : false;
}

/**
 * #314 — Shared cause union for dispatch failure classification.
 * Both classifyDispatchOutcome (adversarial.ts) and classifyFailureCause
 * (work-driver.ts) must use these same names so the operator taxonomy
 * is consistent across async-jobs, adversarial loop, and work-driver.
 */
export type DispatchFailureCause =
  | "success"
  | "self-killed:timeout"
  | "self-killed:inactivity"
  /** #951 — a tool call was in flight when the silence exceeded the tool-inactivity bound; retried like inactivity (a genuine hang shape). */
  | "self-killed:tool-inactivity"
  | "self-killed:abort"
  /** 429 with no parseable delay — conservative pre-#366 handling: halt. */
  | "rate-limited:429"
  /** #366 — 429 whose requested delay is short enough to wait out in-cycle. */
  | "rate-limited:burst"
  /** #366 — 429 whose requested delay is hours away (daily/org quota). */
  | "rate-limited:quota-window"
  /** #366 — spend cap. Waiting genuinely does not help. */
  | "rate-limited:quota-terminal"
  | "provider-severed"
  /** #79 — the provider says the configured model does not exist (404). Re-spawning asks the same question. */
  | "provider-model-unavailable"
  /** #543 — the F1 loop detector ended the child; a repeating call is not a provider fault. */
  | "self-killed:loop"
  /** #543 — the F6 cumulative token budget was crossed; spend cap, not a provider fault. */
  | "self-killed:token-budget"
  /** #754 — the plan step's own wall-clock bound expired; a budget kill, not a provider fault — the plan step's corrective re-dispatch is the recovery, not a wholesale retry. */
  | "self-killed:plan-timeout"
  | "self-killed:child-bound"
  /** The caller's per-child tool-call ceiling ended the child; retrying would repeat it. */
  | "self-killed:tool-call-cap"
  /** The opt-in PI_ENSEMBLE_PROGRESS_SILENCE_MS arm ended a child that emitted without progress; a retry replays the stall. */
  | "self-killed:no-progress"
  /** #2644 — the caller's hung-request lever ended a child whose stream went quiet past its armed
   *  window with no tool in flight. Re-spawning replays the request that hung, so no retry. */
  | "self-killed:stall"
  /** #1827 — a reviewer re-read its own skill file past PI_ENSEMBLE_REVIEW_SKILL_READS. A self-inflicted cap: re-spawning reads the same file again, so no retry. */
  | "self-killed:review-skill-reread"
  | "crashed"
  | "crashed-unknown";

/**
 * #314 — Named constant for the adversarial loop's transient (provider-severed)
 * retry depth. Deliberately 3 (not work-driver's TRANSIENT_MAX_RETRIES=2)
 * because adversarial reviews are short-lived and the cost of a wasted retry
 * is lower than the cost of a false handoff.
 */
export const ADVERSARIAL_TRANSIENT_MAX_RETRIES = 3;

/**
 * The verdicts `agents-base/adversarial-developer.md` offers the reviewer.
 * Two of them are documented there as non-blocking; see `adversarial-verdict.ts`
 * for what each costs the loop.
 */
export type AdversarialVerdictStatus =
  | "CRITICAL_ISSUES_FOUND"
  | "ISSUES_FOUND"
  | "MINOR_OBSERVATIONS"
  | "APPROVED";

export interface AdversarialVerdict {
  status: AdversarialVerdictStatus;
  findings: string;
  raw: string;
  /**
   * #408 — false when no VERDICT marker could be read and the status was
   * defaulted. `findings` then carries unstructured prose, not review output,
   * and callers must not present it to a fix-developer as a list of defects.
   * Required: a parse that succeeds must say so explicitly, because absence
   * reads as unparsed (the #1114 regression).
   */
  verdictParsed: boolean;
}
