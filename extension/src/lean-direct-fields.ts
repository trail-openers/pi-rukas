import { isFullCommitSha } from "./commit-sha.ts";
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
import {
  type EarlyReviewRecord,
  earlyReviewField,
  earlyReviewProblem,
} from "./lean-direct-early-record.ts";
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
  for (const flag of ["fullSatisfied", "baseSkipped"])
    if (v[flag] !== undefined && typeof v[flag] !== "boolean")
      return `outcome directVerify.${flag} must be a boolean`;
  if (v.fullSatisfiedBy !== undefined && !isSatisfiedBy(v.fullSatisfiedBy))
    return "outcome directVerify.fullSatisfiedBy must be identical or covering";
  if (v.legSeconds !== undefined && !isSeconds(v.legSeconds))
    return "outcome directVerify.legSeconds must map leg names to non-negative seconds";
  const early = earlyReviewProblem(v.earlyReview);
  if (early !== undefined) return early;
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

function isSatisfiedBy(value: unknown): value is "identical" | "covering" {
  return value === "identical" || value === "covering";
}

/** A map of leg name to the seconds it took. */
export function isSeconds(value: unknown): value is Record<string, number> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)
  );
}

/** The project suite behind the gate's verdict, as numbers: what the shadow certificate reads. */
export interface DirectRoster {
  /** The head run's true total of tests. */
  total: number;
  /** How many of them failed, up to the roster's own name cap; a green with some is red at base too. */
  failed: number;
  /** How many edited test files' base versions fail against the head code. */
  baseVersionRed: number;
  /** The pre-existing test files this run edited whose base version passed. */
  editedFiles: string[];
}

/**
 * A list's length, or the number a record already holds in its place; nothing recorded is 0. A `null` is
 * something recorded (a `NaN`, on disk), so it is not 0.
 */
const countOf = (v: unknown): unknown => (Array.isArray(v) ? v.length : v === undefined ? 0 : v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/**
 * The gate's roster as {@link DirectRoster}, from the full record the gate built or from this compact
 * one read back. Anything else is `undefined`, which is dropped and never refuses a load: no step reads
 * it, and a missing roster can only withhold the certificate.
 */
export function directRoster(value: unknown): DirectRoster | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const [total, failed, baseVersionRed] = [v.total, countOf(v.failed), countOf(v.baseVersionRed)];
  const edited = v.editedFiles === undefined ? [] : v.editedFiles;
  if (!isCount(total) || !isCount(failed) || !isCount(baseVersionRed)) return undefined;
  if (!Array.isArray(edited) || !edited.every((f) => typeof f === "string")) return undefined;
  return { total, failed, baseVersionRed, editedFiles: edited.slice(0, EDITED_FILES_MAX) };
}

/** How many edited test files the compact roster names. */
const EDITED_FILES_MAX = 50;

/** A direct head is a full commit oid or nothing. */
export function isDirectHead(value: unknown): value is string {
  return typeof value === "string" && isFullCommitSha(value);
}

/**
 * Where a direct-only run's branch went after the direct step: the `review` step saves it as it happens,
 * so a throw keeps it, and the handback reads it to know the direct gate's green is not about this head.
 */
export interface DirectMoved {
  head: string;
  /** The fix loop's own gate reading, when it was taken at `head`. */
  gate?: DirectVerifyRecord["verdict"];
}

/** Why a `directMoved` record is not one this run may carry, or `undefined`. */
export function directMovedProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return "outcome directMoved must be an object";
  const v = value as Record<string, unknown>;
  if (!isDirectHead(v.head)) return "outcome directMoved.head must be a 40-hex commit sha";
  if (v.gate !== undefined && !VERDICTS.some((one) => one === v.gate))
    return `outcome directMoved.gate must be one of ${VERDICTS.join(", ")}`;
  return undefined;
}

/** The outcome field, rebuilt from what {@link directMovedProblem} admitted. */
export function directMovedField(oc: Record<string, unknown>): { directMoved?: DirectMoved } {
  if (oc.directMoved === undefined) return {};
  const { head, gate } = oc.directMoved as DirectMoved;
  return { directMoved: { head, ...(gate === undefined ? {} : { gate }) } };
}

/** The direct gate's telemetry, rebuilt from the fields its rules admitted. */
export function buildDirectVerify(value: unknown): DirectVerifyRecord {
  const v = value as Record<string, unknown>;
  // The gate hands over its full roster; the record keeps the compact one.
  const roster = directRoster(v.roster ?? v.projectRoster);
  return {
    verdict: v.verdict as DirectVerifyRecord["verdict"],
    ...(typeof v.verifiedHead === "string" ? { verifiedHead: v.verifiedHead } : {}),
    reason: v.reason as string,
    ...(isSeconds(v.legSeconds) ? { legSeconds: { ...v.legSeconds } } : {}),
    ...(typeof v.fullSatisfied === "boolean" ? { fullSatisfied: v.fullSatisfied } : {}),
    ...(isSatisfiedBy(v.fullSatisfiedBy) ? { fullSatisfiedBy: v.fullSatisfiedBy } : {}),
    ...(typeof v.baseSkipped === "boolean" ? { baseSkipped: v.baseSkipped } : {}),
    ...(v.commandCriteria === undefined
      ? {}
      : { commandCriteria: validatedCommandCriteria(v.commandCriteria) }),
    ...(v.commandNotRunnable === undefined
      ? {}
      : { commandNotRunnable: validatedCommandNotRunnable(v.commandNotRunnable) }),
    ...(roster === undefined ? {} : { roster }),
    // A flag nobody can read is a cut: it can only withhold the certificate.
    ...(v.wallCut === undefined || v.wallCut === false ? {} : { wallCut: true }),
    ...earlyReviewField(v.earlyReview),
  };
}

/** What the gate cost and which suite runs it did not repeat. Absent on a gate that ran no leg. */
export interface DirectVerifyMeasures {
  /** Wall seconds per leg that started (`roster`, `fast`, `full`, `commands`), its re-runs and base
   *  runs included. A leg that did not run has no entry. */
  legSeconds?: Record<string, number>;
  /** `verify.full` was not run: the roster's green head run answered for it. Absent without a roster. */
  fullSatisfied?: boolean;
  /** How: `identical` is the same words; `covering` is the tier's runner over the whole tree, a
   *  different command, so a `full` over one directory of it was never observed on its own. */
  fullSatisfiedBy?: "identical" | "covering";
  /** The roster ran no base suite, because its head run failed nothing. Absent without a roster. */
  baseSkipped?: boolean;
  /** The gate's clock cut or refused a leg. */
  wallCut?: true;
  /** Whether the proof reviewer was bought beside this gate (`lean-direct-early-record.ts`). */
  earlyReview?: EarlyReviewRecord;
}

/** The direct gate's telemetry, as the record holds it. */
export interface DirectVerifyRecord extends DirectVerifyMeasures {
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
  /** The project suite the gate ran, when it built one. */
  roster?: DirectRoster;
}
