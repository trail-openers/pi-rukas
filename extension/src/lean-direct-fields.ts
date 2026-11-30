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
 * commit or a reason that says nothing is refused rather than carried. The two command maps are held
 * to `verify`'s own rules for the same fields, so the two gates cannot disagree about what a
 * recorded `command` criterion looks like.
 */
import { isFullCommitSha } from "./commit-sha.ts";
import {
  commandCriteriaProblem,
  commandNotRunnableProblem,
  validatedCommandCriteria,
  validatedCommandNotRunnable,
} from "./lean/state-outcome-maps.ts";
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
  // The field exists to answer "was this head ever checked", so the two halves of that answer are
  // required rather than carried when absent: the commit the legs ran at, and the words they said.
  if (typeof v.reason !== "string" || v.reason.trim() === "")
    return "outcome directVerify.reason must be a non-empty string";
  if (v.reason.length > DIRECT_VERIFY_REASON_CAP)
    return `outcome directVerify.reason must be at most ${String(DIRECT_VERIFY_REASON_CAP)} characters`;
  if (v.verdict !== "unknown" && v.verifiedHead === undefined)
    return "outcome directVerify must name the commit it judged on a green or a red";
  // The same rules the ordinary gate's records are held to, so a hand-edited direct row cannot
  // carry a command map the `verify` loader would have refused.
  for (const [field, rule] of [
    ["commandCriteria", commandCriteriaProblem],
    ["commandNotRunnable", commandNotRunnableProblem],
  ] as const) {
    if (v[field] === undefined) continue;
    const problem = rule(v[field]);
    if (problem !== undefined) return problem.replace("outcome ", "outcome directVerify ");
  }
  return undefined;
}

/** A direct head is a full commit oid or nothing. */
export function isDirectHead(value: unknown): value is string {
  return typeof value === "string" && isFullCommitSha(value);
}

/** The direct gate's telemetry, rebuilt from the fields its rules admitted. */
export function buildDirectVerify(value: unknown): DirectVerifyRecord {
  const v = value as Record<string, unknown>;
  return {
    verdict: v.verdict as DirectVerifyRecord["verdict"],
    ...(typeof v.verifiedHead === "string" ? { verifiedHead: v.verifiedHead } : {}),
    reason: v.reason as string,
    ...(v.commandCriteria === undefined
      ? {}
      : { commandCriteria: validatedCommandCriteria(v.commandCriteria) }),
    ...(v.commandNotRunnable === undefined
      ? {}
      : { commandNotRunnable: validatedCommandNotRunnable(v.commandNotRunnable) }),
  };
}

/** The direct gate's telemetry, as the record holds it. */
export interface DirectVerifyRecord {
  verdict: "green" | "red" | "unknown";
  /** The commit the legs ran at, when the tree could be read at all. */
  verifiedHead?: string;
  /** The legs' own words, each named by the leg that spoke. */
  reason: string;
  /** The `command` criteria the leg EXECUTED and that exited 0, by id. Beside the verdict, so the
   *  answer to "what did the direct gate actually check?" is one record rather than the reason's
   *  prose — the acceptance table reads command cells off it, exactly as it does a `verify`'s. */
  commandCriteria?: Record<string, string>;
  /** Why each `command` criterion did not run, by id. */
  commandNotRunnable?: Record<string, string>;
}
