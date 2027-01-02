/**
 * lean-direct-fields — the record the direct attempt's own gate writes, and its rules.
 *
 * The direct head is delivered before any test contract exists, so the ordinary gate cannot judge it
 * (`verify` refuses a log with no frozen tests). This is the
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
  type PreexistingTierRecord,
  RECORD_MAX_ENTRIES,
  ROSTER_PATH_MAX_CHARS,
  commandCriteriaProblem,
  commandNotRunnableProblem,
  preexistingFailuresProblem,
  reasonNamesEveryFailure,
  validatedCommandCriteria,
  validatedCommandNotRunnable,
  validatedPreexistingFailures,
} from "./lean/state-outcome-maps.ts";
/** What the direct gate's telemetry may claim. Anything else is refused on load. */
const VERDICTS: readonly string[] = ["green", "red", "unknown"];

/** The default reason bound; a complete disclosure may exceed it only when every name is present. */
export const DIRECT_VERIFY_REASON_CAP = 1200;

/**
 * How many newly failing test ids the record may name. The list exists to brief ONE fix round, and a
 * round that read two hundred names fixes none of them; past the cap the record says so with
 * {@link DirectVerifyRecord.newlyFailingTruncated} rather than passing a partial set off as the whole one.
 */
export const NEWLY_FAILING_MAX = 25;

/** How long a tier's name may read. The project's config names the tier, not a runner, and the brief
 *  prints it inline. */
export const DIRECT_TIER_NAME_CAP = 60;

/** The proof findings one repair round may be briefed with. */
export const PROOF_BLOCKING_MAX = 6;
/** The check text kept beside each finding; the durable record refuses anything wider. */
export const PROOF_CHECK_TEXT_MAX = 20_000;

/** One proven blocking finding and the check that proved it, ready for a repair child. */
export interface ProofBlocking {
  severity: "CRITICAL" | "HIGH";
  claim: string;
  check: string;
  command: string;
  checkText: string;
}

/** Why a persisted repair brief is not one this run may carry, or `undefined`. */
export function proofBlockingProblem(value: unknown): string | undefined {
  if (!Array.isArray(value)) return "outcome proofBlocking must be an array";
  if (value.length > PROOF_BLOCKING_MAX)
    return `outcome proofBlocking must hold at most ${String(PROOF_BLOCKING_MAX)} rows`;
  for (const [i, row] of value.entries()) {
    if (typeof row !== "object" || row === null || Array.isArray(row))
      return `outcome proofBlocking row ${String(i)} must be an object`;
    const r = row as Record<string, unknown>;
    if (r.severity !== "CRITICAL" && r.severity !== "HIGH")
      return `outcome proofBlocking row ${String(i)} severity must be HIGH or CRITICAL`;
    for (const field of ["claim", "check", "command"] as const)
      if (typeof r[field] !== "string" || (r[field] as string).trim() === "")
        return `outcome proofBlocking row ${String(i)} ${field} must be a non-empty string`;
    if (typeof r.checkText !== "string")
      return `outcome proofBlocking row ${String(i)} checkText must be a string`;
    if (r.checkText.length > PROOF_CHECK_TEXT_MAX)
      return `outcome proofBlocking row ${String(i)} checkText must be at most ${String(PROOF_CHECK_TEXT_MAX)} characters`;
  }
  return undefined;
}

/** Rebuild only the fields the loader admitted, without carrying child-authored extras. */
export function buildProofBlocking(value: unknown): ProofBlocking[] | undefined {
  if (proofBlockingProblem(value) !== undefined || !Array.isArray(value)) return undefined;
  return (value as Record<string, unknown>[]).map((r) => ({
    severity: r.severity as ProofBlocking["severity"],
    claim: r.claim as string,
    check: r.check as string,
    command: r.command as string,
    checkText: r.checkText as string,
  }));
}

/** The tier a red gate blames: which one, and what it said. The gate's shape and the record's shape. */
export interface DirectTierRed {
  name: string;
  reason: string;
}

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
  const preexistingProblem = directPreexistingProblem(v.preexistingFailures);
  if (preexistingProblem !== undefined) return preexistingProblem;
  const disclosureComplete =
    v.preexistingFailures === undefined || reasonNamesEveryFailure(v.reason, v.preexistingFailures);
  if (v.reason.length > DIRECT_VERIFY_REASON_CAP && !disclosureComplete)
    return `outcome directVerify.reason must be at most ${String(DIRECT_VERIFY_REASON_CAP)} characters`;
  if (v.preexistingFailures !== undefined && !disclosureComplete)
    return "outcome directVerify.reason must name every pre-existing failure";
  if (v.verdict !== "unknown" && v.verifiedHead === undefined)
    return "outcome directVerify must name the commit it judged on a green or a red";
  for (const flag of ["fullSatisfied", "baseSkipped"])
    if (v[flag] !== undefined && typeof v[flag] !== "boolean")
      return `outcome directVerify.${flag} must be a boolean`;
  if (v.fullSatisfiedBy !== undefined && !isSatisfiedBy(v.fullSatisfiedBy))
    return "outcome directVerify.fullSatisfiedBy must be identical or covering";
  if (v.legSeconds !== undefined && !isSeconds(v.legSeconds))
    return "outcome directVerify.legSeconds must map leg names to non-negative seconds";
  // The newly-failing list is the fix round's brief, so it is judged like the roster names it came from:
  // every name is bounded text carrying no control character, and the list is capped.
  if (v.newlyFailing !== undefined) {
    if (!Array.isArray(v.newlyFailing))
      return "outcome directVerify.newlyFailing must be a string[]";
    if (v.newlyFailing.length > NEWLY_FAILING_MAX)
      return `outcome directVerify.newlyFailing must hold at most ${String(NEWLY_FAILING_MAX)} entries`;
    for (const name of v.newlyFailing as unknown[]) {
      const problem = directNameProblem(name);
      if (problem !== undefined) return `outcome directVerify.newlyFailing entry ${problem}`;
    }
  }
  if (v.newlyFailingTruncated !== undefined && typeof v.newlyFailingTruncated !== "boolean")
    return "outcome directVerify.newlyFailingTruncated must be a boolean";
  // The tier that decided the red is the fix round's first sentence and the only part of the record
  // printed outside a fence — inline in the brief's own prose — so its name is bounded and keeps no
  // control character, as a roster name does. Its words are fenced, so they need only the shape and
  // the cap the reason is held to; a backtick run in them is neutralised by the fence, never refused.
  if (v.tierRed !== undefined) {
    if (typeof v.tierRed !== "object" || v.tierRed === null || Array.isArray(v.tierRed))
      return "outcome directVerify.tierRed must be an object";
    const t = v.tierRed as Record<string, unknown>;
    if (typeof t.name !== "string" || t.name.trim() === "")
      return "outcome directVerify.tierRed.name must be a non-empty string";
    if (/\p{Cc}/u.test(t.name))
      return "outcome directVerify.tierRed.name must not contain a control character";
    if (t.name.length > DIRECT_TIER_NAME_CAP)
      return `outcome directVerify.tierRed.name must be at most ${String(DIRECT_TIER_NAME_CAP)} characters`;
    if (typeof t.reason !== "string" || t.reason.trim() === "")
      return "outcome directVerify.tierRed.reason must be a non-empty string";
    if (t.reason.length > DIRECT_VERIFY_REASON_CAP)
      return `outcome directVerify.tierRed.reason must be at most ${String(DIRECT_VERIFY_REASON_CAP)} characters`;
  }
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

/** Validate per-tier disclosures with the CI shape rules and the direct gate's complete-list rule. */
function directPreexistingProblem(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome directVerify.preexistingFailures must be an object";
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0)
    return "outcome directVerify.preexistingFailures must name at least one tier";
  if (entries.length > RECORD_MAX_ENTRIES)
    return `outcome directVerify.preexistingFailures must hold at most ${RECORD_MAX_ENTRIES} tiers`;
  for (const [tier, entry] of entries) {
    if (tier.length === 0 || tier.length > DIRECT_TIER_NAME_CAP || /\p{Cc}/u.test(tier))
      return `outcome directVerify.preexistingFailures tier ${JSON.stringify(tier)} is not a bounded name`;
    const problem = preexistingFailuresProblem({ full: entry }, { complete: true });
    if (problem !== undefined)
      return problem
        .replace("outcome preexistingFailures", "outcome directVerify.preexistingFailures")
        .replace("preexistingFailures.full", () => `preexistingFailures.${tier}`);
  }
  return undefined;
}

/** Rebuild only the disclosures the validator admitted, without carrying child-authored extras. */
function buildDirectPreexisting(value: unknown): Record<string, PreexistingTierRecord> | undefined {
  if (value === undefined || directPreexistingProblem(value) !== undefined) return undefined;
  const out = Object.create(null) as Record<string, PreexistingTierRecord>;
  for (const [tier, entry] of Object.entries(value as Record<string, unknown>)) {
    const record = validatedPreexistingFailures({ full: entry }, { complete: true })?.full;
    if (record !== undefined) out[tier] = record;
  }
  return out;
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
  /** How many weakened edited test files' base versions fail against the head code. */
  baseVersionRed: number;
  /** The pre-existing test files this run edited and did not classify as weakened and red. */
  editedFiles: string[];
  /** How many head tests passed, up to the name cap; absent on a record older than the count. */
  passed?: number;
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
  const passed = v.passed === undefined ? undefined : countOf(v.passed);
  if (passed !== undefined && !isCount(passed)) return undefined;
  const editedFiles = edited.slice(0, EDITED_FILES_MAX);
  return {
    total,
    failed,
    baseVersionRed,
    editedFiles,
    ...(passed === undefined ? {} : { passed }),
  };
}

/** How many edited test files the compact roster names. */
const EDITED_FILES_MAX = 50;

/** A direct head is a full commit oid or nothing. */
export function isDirectHead(value: unknown): value is string {
  return typeof value === "string" && isFullCommitSha(value);
}

/** The whole-change reviews bought by the direct step, after its own gate-fix round. */
export interface TicketReviewRecord {
  rounds: 1 | 2;
  complete: boolean;
  left: string[];
  why?: string;
}

export const TICKET_REVIEW_LEFT_MAX = 20;
export const TICKET_REVIEW_ROW_MAX = 300;

/** Why a persisted ticket-review record cannot be trusted, or `undefined`. */
export function ticketReviewProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome ticketReview must be an object";
  const v = value as Record<string, unknown>;
  if (v.rounds !== 1 && v.rounds !== 2) return "outcome ticketReview.rounds must be 1 or 2";
  if (typeof v.complete !== "boolean") return "outcome ticketReview.complete must be a boolean";
  if (!Array.isArray(v.left) || v.left.length > TICKET_REVIEW_LEFT_MAX)
    return `outcome ticketReview.left must hold at most ${String(TICKET_REVIEW_LEFT_MAX)} entries`;
  for (const row of v.left as unknown[]) {
    if (typeof row !== "string" || row.trim() === "")
      return "outcome ticketReview.left entries must be non-empty strings";
    if (Array.from(row).length > TICKET_REVIEW_ROW_MAX || /\p{Cc}/u.test(row))
      return "outcome ticketReview.left entries must be one bounded line";
  }
  if (v.why !== undefined) {
    if (typeof v.why !== "string" || v.why.trim() === "")
      return "outcome ticketReview.why must be a non-empty string";
    if (Array.from(v.why).length > TICKET_REVIEW_ROW_MAX || /\p{Cc}/u.test(v.why))
      return "outcome ticketReview.why must be one bounded line";
  }
  return undefined;
}

/** Rebuild a validated record without carrying unknown fields into the run log. */
export function buildTicketReview(value: unknown): TicketReviewRecord | undefined {
  if (ticketReviewProblem(value) !== undefined) return undefined;
  const v = value as Record<string, unknown>;
  return {
    rounds: v.rounds as 1 | 2,
    complete: v.complete as boolean,
    left: [...(v.left as string[])],
    ...(typeof v.why === "string" ? { why: v.why } : {}),
  };
}

/**
 * Where a direct-only run's branch went after the direct step: the `review` step saves it as it happens,
 * so a throw keeps it, and the handback reads it to know the direct gate's green is not about this head.
 */
export interface DirectMoved {
  head: string;
  /** A gate reading taken at `head`, when a run recorded one (states from the removed fix loop may carry it). */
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
  const disclosureProblem = directPreexistingProblem(v.preexistingFailures);
  const disclosureComplete =
    v.preexistingFailures === undefined ||
    (typeof v.reason === "string" && reasonNamesEveryFailure(v.reason, v.preexistingFailures));
  if (
    v.preexistingFailures !== undefined &&
    (disclosureProblem !== undefined || !disclosureComplete)
  ) {
    // Never turn an undisclosed excuse into an unqualified green by dropping its invalid field.
    const verifiedHead =
      typeof v.verifiedHead === "string" && isFullCommitSha(v.verifiedHead)
        ? v.verifiedHead
        : undefined;
    return {
      verdict: verifiedHead === undefined ? "unknown" : "red",
      ...(verifiedHead === undefined ? {} : { verifiedHead }),
      reason:
        "direct verify (telemetry only): pre-existing failure disclosure refused; the leg remains red",
    };
  }
  // The gate hands over its full roster; the record keeps the compact one.
  const roster = directRoster(v.roster ?? v.projectRoster);
  const preexisting = buildDirectPreexisting(v.preexistingFailures);
  return {
    verdict: v.verdict as DirectVerifyRecord["verdict"],
    ...(typeof v.verifiedHead === "string" ? { verifiedHead: v.verifiedHead } : {}),
    reason: v.reason as string,
    ...(isSeconds(v.legSeconds) ? { legSeconds: { ...v.legSeconds } } : {}),
    // The gate hands over the roster's own newly-failing set; the record keeps the capped names and
    // whether the cap cut them. An absent or empty list is dropped — the absence is what tells the step
    // there was no own-change red to buy a round for, and an empty list would read as one.
    ...(isNameList(v.newlyFailing) && v.newlyFailing.length > 0
      ? {
          newlyFailing: v.newlyFailing.slice(0, NEWLY_FAILING_MAX),
          ...(v.newlyFailingTruncated === true ? { newlyFailingTruncated: true } : {}),
        }
      : {}),
    // The first tier the gate judged red at head and green at base — the round's brief leads with it,
    // and a later tier's red never displaces it.
    ...(isTierRed(v.tierRed)
      ? {
          tierRed: {
            name: v.tierRed.name.slice(0, DIRECT_TIER_NAME_CAP),
            reason: v.tierRed.reason.slice(0, DIRECT_VERIFY_REASON_CAP),
          },
        }
      : {}),
    ...(typeof v.fullSatisfied === "boolean" ? { fullSatisfied: v.fullSatisfied } : {}),
    ...(isSatisfiedBy(v.fullSatisfiedBy) ? { fullSatisfiedBy: v.fullSatisfiedBy } : {}),
    ...(typeof v.baseSkipped === "boolean" ? { baseSkipped: v.baseSkipped } : {}),
    ...(v.commandCriteria === undefined
      ? {}
      : { commandCriteria: validatedCommandCriteria(v.commandCriteria) }),
    ...(v.commandNotRunnable === undefined
      ? {}
      : { commandNotRunnable: validatedCommandNotRunnable(v.commandNotRunnable) }),
    ...(preexisting === undefined ? {} : { preexistingFailures: preexisting }),
    ...(roster === undefined ? {} : { roster }),
    // A flag nobody can read is a cut: it can only withhold the certificate.
    ...(v.wallCut === undefined || v.wallCut === false ? {} : { wallCut: true }),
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
  /** The roster ran no base suite: its head run failed nothing, or its head failures reach the names
   *  cap. The leg reason distinguishes the two; absent without a roster. */
  baseSkipped?: boolean;
  /** The gate's clock cut or refused a leg. */
  wallCut?: true;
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
  /**
   * The roster's own `newlyFailing` set — the project tests that PASSED at the run's base commit and
   * fail at this head — which is the single oracle for "this run broke these": no second comparison is
   * ever taken from the roster's counts. Names only, capped at {@link NEWLY_FAILING_MAX}, and present
   * only when the roster could name the set in full. A tier-only red, an unexplained red, a capped base
   * list and a no-pass roster all leave it absent, which is what tells the step there is no own-change
   * round to buy.
   */
  newlyFailing?: string[];
  /** {@link NEWLY_FAILING_MAX} cut the list, so the brief says so rather than implying it is complete. */
  newlyFailingTruncated?: boolean;
  /** Legs whose red was excused because every head failure also appeared at the base. */
  preexistingFailures?: Record<string, PreexistingTierRecord>;
  /**
   * The FIRST project tier the gate judged red at this head and green at the base — the run's own tier
   * break, with the tail that says what it died of. A tier runs no per-test report, so the roster can
   * name nothing for it; the tier's own words are the only description the fix round can be briefed
   * with. Absent for a red no tier decided, and for a tier the base authored.
   */
  tierRed?: DirectTierRed;
}

/** A tier red as {@link buildDirectVerify} may carry it — the shape {@link directVerifyProblem} admits. */
function isTierRed(value: unknown): value is DirectTierRed {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { name?: unknown }).name === "string" &&
    (value as { name: string }).name.trim() !== "" &&
    typeof (value as { reason?: unknown }).reason === "string" &&
    (value as { reason: string }).reason.trim() !== ""
  );
}

/** A roster-name list as {@link buildDirectVerify} may carry it — the same names {@link directVerifyProblem}
 *  admits, so the builder cannot keep an entry the loader would have refused. */
function isNameList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((n) => directNameProblem(n) === undefined);
}

/** Why one newly-failing name is not one the record may carry, or `undefined`. A name may hold a space (a
 *  parameterised case), so this is not the file-name rule the roster's own fields are held to; the control
 *  characters and the length the brief must not carry are the roster's own ({@link ROSTER_PATH_MAX_CHARS}),
 *  stated here so the loader and the builder refuse the same entry. */
function directNameProblem(name: unknown): string | undefined {
  if (typeof name !== "string") return "must be a string";
  if (name === "") return "must not be empty";
  if (/\p{Cc}/u.test(name)) return "must not contain a control character";
  if (name.length > ROSTER_PATH_MAX_CHARS)
    return `must be at most ${String(ROSTER_PATH_MAX_CHARS)} characters`;
  return undefined;
}
