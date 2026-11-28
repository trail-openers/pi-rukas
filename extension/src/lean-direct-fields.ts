/**
 * lean-direct-fields — the record the direct attempt's own gate writes, and its rules.
 *
 * The direct head is delivered before any oracle exists, so the ordinary gate cannot judge it
 * (`verify` refuses a log with no frozen tests, and its red routes a build round). This is the
 * disclosure half of that design: what the direct gate observed about the head it delivered, kept
 * on the `direct` step's own record so an operator and a reviewer can see it, and NOTHING else. It
 * does not license a green, clear the red marker, or reach `land` — `verifiedHead` stays `verify`'s
 * alone for exactly that reason.
 *
 * The rules are strict in the direction of the field's purpose: a record nobody reads can be loose,
 * but this one is read as the answer to "was this head ever checked?", so a verdict that names no
 * commit or a reason that says nothing is refused rather than carried.
 */
import { isFullCommitSha } from "./commit-sha.ts";
import { clipReason } from "./lean/verify-deps.ts";

/** What the direct gate's telemetry may claim. Anything else is refused on load. */
const VERDICTS: readonly string[] = ["green", "red", "unknown"];

/** The longest reason the record carries; the gate clips its own prose, this is the outer bound. */
export const DIRECT_VERIFY_REASON_CAP = 1200;

/** Why a `directVerify` record is not one this run may carry, or `undefined`. */
export function directVerifyProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome directVerify must be an object";
  const v = value as Record<string, unknown>;
  if (typeof v.verdict !== "string" || !VERDICTS.includes(v.verdict))
    return `outcome directVerify.verdict must be one of ${VERDICTS.join(", ")}`;
  if (v.verifiedHead !== undefined) {
    if (typeof v.verifiedHead !== "string" || !isFullCommitSha(v.verifiedHead))
      return "outcome directVerify.verifiedHead must be a 40-hex commit sha";
  }
  if (v.reason !== undefined) {
    if (typeof v.reason !== "string" || v.reason.trim() === "")
      return "outcome directVerify.reason must be a non-empty string";
    if (v.reason.length > DIRECT_VERIFY_REASON_CAP)
      return `outcome directVerify.reason must be at most ${String(DIRECT_VERIFY_REASON_CAP)} characters`;
  }
  // A verdict that names no commit is a claim about a tree nobody read, and a colour with no reason
  // is one nobody could explain: both are refused, since the field exists to answer "was it checked".
  if (v.verdict !== "unknown" && v.verifiedHead === undefined)
    return "outcome directVerify must name the commit it judged on a green or a red";
  if (v.verdict !== "green" && v.reason === undefined)
    return "outcome directVerify must say why it is not green";
  return undefined;
}

/** The direct gate's telemetry, as the record holds it. */
export interface DirectVerifyRecord {
  verdict: "green" | "red" | "unknown";
  /** The commit the legs ran at, when the tree could be read at all. */
  verifiedHead?: string;
  /** The legs' own words, each named by the leg that spoke. */
  reason?: string;
}

/** The gate's own answer, clipped to the record's bound. */
export function clipDirectVerifyReason(reason: string): string {
  return clipReason(reason);
}
