/**
 * lean/state-outcome — the validator and rebuilder for ONE step's `outcome`.
 *
 * Split from `state.ts` along the seam the file already had: `assertRun` delegates the
 * whole outcome question here, so the durable record keeps its field-by-field claim while
 * the shape of what a step may report lives where a step author reads it.
 *
 * Every check guards a field a LATER reader indexes: `publishedHead` is what the land gate matches against the
 * PR head, and `prUrl` is the address `handback` prints. A value that is present but the
 * wrong shape is a record that reads as evidence and never matches.
 */
import { isFullCommitSha } from "../commit-sha.ts";
import { attemptsField } from "../lean-direct-attempts.ts";
import {
  directCertificateField,
  directFindingsField,
  directSalvageField,
  loadedCertificate,
} from "../lean-direct-certificate.ts";
import { directFellCauseField } from "../lean-direct-fell-cause.ts";
import {
  buildDirectVerify,
  buildProofBlocking,
  buildTicketReview,
  directMovedField,
  isDirectHead,
} from "../lean-direct-fields.ts";
import {
  directReviewSkipLandingField,
  directReviewSkipLandingProblem,
  directReviewSwitchedOffField,
  directReviewSwitchedOffProblem,
} from "../lean-direct-proof-review-switch.ts";
import { directTakenBackField } from "../lean-direct-taken-back.ts";
import { prReadBackField } from "../lean-pr-read-back.ts";
import { refusalFields } from "../lean-refusal-fields.ts";
import { unpreparedFields } from "../lean-unprepared.ts";
import { HANDOFF_CHANNELS } from "../work-driver-handoff-channel.ts";
import { derivedSpecProblem } from "./state-derived-spec.ts";
import { validatedDispatches } from "./state-dispatches.ts";
import { buildRedRecord } from "./state-outcome-gates.ts";
import { type PreexistingTierRecord, validatedPreexistingFailures } from "./state-outcome-maps.ts";
import { RECORD_RULES } from "./state-outcome-records.ts";
import { derivedSpecOutcomeFields } from "./state-outcome-spec-fields.ts";
import type { LeanState, Outcome } from "./state.ts";
import type { DispatchUsageRow } from "./step-budget.ts";

/**
 * The states that REPORT how a run ended rather than do work on it. The single definition
 * lives in `state.ts`; this copy is local because `state.ts` imports this file as its
 * validator, so a binding reaching back is a cycle read before init.
 * `test-lean-state-outcome.ts` pins the two equal.
 */
export const REPORTING_STATES: readonly LeanState[] = ["handback", "decline"];

/**
 * A publish step's PR URL: https text, no whitespace, bounded in length.
 *
 * Exported because `handback` applies the SAME rule when it reads the field back: an
 * in-memory log reaches `handbackOutcome` without passing through the loader, so a
 * multi-line blob stuffed into `prUrl` would otherwise print into a comment verbatim.
 */
export const PR_URL = /^https:\/\/\S+$/;
export const PR_URL_MAX_CHARS = 500;
/** The longest `directNoRepair` line the record keeps: the room's own sentence is well under it. */
const NO_REPAIR_MAX = 500;

/**
 * The one reader of that rule: `url` as validated text, or `undefined`. Both callers ask
 * the same three tests of a value that arrived as `unknown`, so a change to what "a URL we
 * will print" means lands in one place.
 */
export function validPrUrl(url: unknown): string | undefined {
  if (typeof url !== "string" || url === "") return undefined;
  if (url.length > PR_URL_MAX_CHARS) return undefined;
  return PR_URL.test(url) ? url : undefined;
}

/**
 * The states that may record what their children cost — the ONE statement of that set. A
 * widening that lands on one expression of it and not the other quietly shrinks a run's
 * cost record.
 *
 * `review` is in this set: it pays for a proof reviewer and its fixer per round, so it
 * MUST record cost. A review breach THROWS rather than routing a verdict.
 *
 * `ready` is in it for the same reason on a smaller scale: in `derive` intake mode it pays
 * for the drafting child, and a state outside this set has its rows DROPPED rather than
 * refused — the cost goes missing silently.
 * `publish` pays for the child that checks a host's approved spec.
 */
export const DISPATCH_STATES: readonly LeanState[] = [
  "review",
  "ready",
  "publish",
  // The direct attempt's rows are real spend too; `direct` joins the states whose rows survive.
  "direct",
];

/**
 * Which state is allowed to record which evidence-bearing field. One table, one `includes`
 * reads it: an owner is a state or a SET of states.
 *
 * A field that arrived on a step that never produced it is not extra information — it is a
 * forged record that reads as evidence. `assertRun` refuses a breach at load with the
 * step's own key in the message, so a hand-edited file is never driven.
 */
const OWNER_OF_FIELD: Readonly<Record<string, LeanState | readonly LeanState[]>> = {
  prUrl: "publish", // Publish's own record of what it pushed; elsewhere it claims a commit that
  // step never shipped.
  publishedHead: "publish",
  draft: ["publish", "land"], // `land` put a head no review finished on back to draft.
  personMerges: "land",
  // The two steps that REPORT how a run ended are the only ones that may claim a comment
  // reached the forge.
  posted: REPORTING_STATES,
  // Only they may carry the comment they built: a gate that stamped one would put a child's
  // prose on the record as the run's own closing statement.
  report: REPORTING_STATES,
  attention: REPORTING_STATES,
  withheld: "handback",
  refusedText: ["ready"],
  refusedQuote: ["ready"],
  // The only steps that may name the channel they reported on.
  channel: REPORTING_STATES,
  dispatches: DISPATCH_STATES,
  // Only `ready` may record a derived contract: a step that never ran the deriving
  // child has no evidence for a contract no author wrote.
  derivedSpec: "ready",
  // The same for the commit the run was judged at: a step stamping its own
  // `baseSha` would anchor a diff, a config read and a verify verdict to a commit the
  // run never seeded.
  baseSha: "ready",
  notConfigured: "ready",
  // Both recorded by the `direct` step alone.
  directVerify: "direct",
  ticketReview: "direct",
  directHead: "direct",
  // #2929 — `--adopt`: the one seeded direct outcome. The verb's entry check resolved the head and
  // checked it against the base BEFORE the record existed; `ready` carries the verdict the check
  // answered with, and the seeded-outcome path is the only walk that reaches `review` without a
  // `direct` step. Owned by `ready` alone: any other step carrying an adopted head would claim a
  // head the entry check never resolved, and an `adopted` verdict without the head it names is
  // refused below — the field is the evidence, so it travels with the kind or nowhere.
  adoptedHead: "ready",
  // The fold-arm fall-through cause the `direct` step's own fold produced; elsewhere it would be a
  // cause some other step never observed.
  directFellCause: "direct",
  // The protected paths the `direct` step's own folds took back (#3269).
  directTakenBack: "direct",
  directResumed: "direct",
  attempts: "direct",
  directMoved: "review",
  // The forge's answer after the mark; `review` is the only step that marks a PR ready.
  prReadBack: "review",
  // #2943 AC4 — the proof review's own counts. The step that ran the checks is the only one
  // that can state them; anywhere else they would be numbers no check produced.
  findings: "review",
  proven: "review",
  unproven: "review",
  // #2996 — the bound-cut arm's salvaged rows. The step that ran the reviewer is the only one that
  // can state what it filed; the handback prints these, so a copy elsewhere puts a child's prose on
  // the record as another step's claim.
  directSalvage: "review",
  directFindings: "review",
  proofBlocking: "review",
  // #3425 — the review that decided no repair could finish in time is the only one that can say why.
  directNoRepair: "review",
  // The skipped arm's identity is fixed by the review step's own record.
  directReviewSwitchedOff: "review",
  // The separate landing opt-in and its recorded operator decision share that record.
  directReviewSkipLanding: "review",
  // Which tier and which criterion a red gate failed on. The two steps that RUN the gate,
  // and no other: `handback` printing a tier nobody ran would send a host to a check this
  // run never made.
  red: "ci",
  ciNotRun: "ci",
  ciFailed: "ci",
  // The full tier `ci` excused over the base commit: it licenses a GREEN over a tier that exited non-zero, so
  // only the step that ran that tier may carry the record.
  preexistingFailures: "ci",
  // The head facts of a handback that shipped a verified head.
  // `handback` alone: any other step carrying them would claim a move its own step never
  // made, and the rewind is the reporting step's act, not a gate's verdict.
  shippedHead: "handback",
  shippedVerified: "handback",
};

/**
 * The rows of a step's dispatches, attached only when the step paid for one. A step that
 * never dispatched records nothing: `[]` would put a key saying "zero children" where the
 * truth is "this step is not one that dispatches".
 */
function rowsField(rows: DispatchUsageRow[]): { dispatches?: DispatchUsageRow[] } {
  return rows.length === 0 ? {} : { dispatches: rows };
}

/** A malformed skip marker must not disappear when a certificate is rebuilt. */
function rawReviewSwitchProblem(
  oc: Record<string, unknown>,
  state: LeanState | undefined,
): string | undefined {
  if (
    state !== "review" ||
    typeof oc.directCertificate !== "object" ||
    oc.directCertificate === null
  )
    return undefined;
  const rawReview = (oc.directCertificate as Record<string, unknown>).review;
  if (typeof rawReview !== "object" || rawReview === null || Array.isArray(rawReview))
    return undefined;
  const switchedOff = (rawReview as Record<string, unknown>).switchedOff;
  if (switchedOff !== undefined && typeof switchedOff !== "boolean")
    return "outcome directCertificate.review.switchedOff must be a boolean";
  if (switchedOff === true && oc.directReviewSwitchedOff === undefined)
    return "outcome review.switchedOff requires directReviewSwitchedOff";
  return undefined;
}

/**
 * Why a step's own report of itself is not a valid outcome, or `undefined`.
 * With `state` supplied, a field belonging to another state is refused; omitting
 * it keeps the shape-only checks for callers that have not resolved the state yet.
 */
export function outcomeProblem(
  oc: Record<string, unknown>,
  state?: LeanState,
  progress = false,
): string | undefined {
  if (typeof oc.kind !== "string") return "outcome needs a string kind";
  // Step-owned fields are checked BEFORE their shape: a forged `prUrl` on a handback step
  // is refused whatever its value, so a caller cannot dodge the ownership rule with a
  // well-formed URL.
  if (state !== undefined) {
    for (const [field, owner] of Object.entries(OWNER_OF_FIELD)) {
      if (oc[field] === undefined) continue;
      if (Array.isArray(owner) ? !owner.includes(state) : owner !== state)
        return `outcome ${field} is only recorded by a ${String(owner)} step, not a ${state} step`;
    }
  }
  // `next()` calls `.join` on this when it routes a refusal, so a string-valued
  // `failedRules` is a crash waiting in the report path.
  if (
    oc.failedRules !== undefined &&
    (!Array.isArray(oc.failedRules) || oc.failedRules.some((x) => typeof x !== "string"))
  )
    return "outcome failedRules must be a string[]";
  // The derived contract is the document nine steps execute, so it is held to the
  // contract's own rules on load rather than carried: see `state-derived-spec.ts`.
  if (oc.derivedSpec !== undefined) {
    const derived = derivedSpecProblem(oc.derivedSpec);
    if (derived !== undefined) return `outcome ${derived}`;
  }
  // Matched to the direct head for EQUALITY by the result's `prState`, so it takes the
  // same shape rule. Same predicate `state.ts` holds `baseSha` to.
  if (oc.publishedHead !== undefined) {
    if (typeof oc.publishedHead !== "string" || !isFullCommitSha(oc.publishedHead))
      return "outcome publishedHead must be a 40-hex commit sha";
  }
  // The handback's head fact is a full oid, so a truncated or mistyped value is refused
  // rather than carried: the comment prints it as evidence of what shipped.
  if (
    oc.shippedHead !== undefined &&
    (typeof oc.shippedHead !== "string" || !isFullCommitSha(oc.shippedHead))
  )
    return "outcome shippedHead must be a 40-hex commit sha";
  if (oc.shippedVerified !== undefined && typeof oc.shippedVerified !== "boolean")
    return "outcome shippedVerified must be a boolean";
  for (const [field, rule] of Object.entries(RECORD_RULES)) {
    if (oc[field] === undefined) continue;
    const problem = rule(oc[field]);
    if (problem !== undefined) return problem;
  }
  if (oc.directHead !== undefined && !isDirectHead(oc.directHead))
    return "outcome directHead must be a 40-hex commit sha";
  // #2929 — the seeded adoption head is the head the entry check resolved, and the record's only
  // evidence of what was adopted: the same shape rule `directHead` holds, and the same coupling in
  // both directions — the `adopted` kind with no head names nothing to adopt, and a head without
  // the kind is a field no verdict produced. A handler that returns the lying pair is a handler
  // bug, refused at the engine's own gate (`apply`), never carried and never routed.
  if (typeof oc.adoptedHead === "string" && !isFullCommitSha(oc.adoptedHead))
    return "outcome adoptedHead must be a 40-hex commit sha";
  if (oc.kind === "adopted" && !isFullCommitSha(String(oc.adoptedHead ?? "")))
    return "outcome adopted must carry adoptedHead, the 40-hex commit the entry check resolved";
  if (oc.kind !== "adopted" && oc.adoptedHead !== undefined)
    return "outcome adoptedHead is carried only by the seeded adopted verdict";
  // `prUrl` is the address `handback` prints, so it is refused when it is not https url
  // text; the length bound keeps a blob out of the record.
  if (oc.prUrl !== undefined) {
    if (typeof oc.prUrl !== "string" || !PR_URL.test(oc.prUrl))
      return "outcome prUrl must be an https URL";
    if (oc.prUrl.length > PR_URL_MAX_CHARS)
      return `outcome prUrl must be at most ${PR_URL_MAX_CHARS} characters`;
  }
  // `posted` is the report steps' delivery claim, so it is a boolean or nothing: a truthy
  // string would survive a reader that asks `if (outcome.posted)`.
  if (oc.posted !== undefined && typeof oc.posted !== "boolean")
    return "outcome posted must be a boolean";
  if (oc.personMerges !== undefined && oc.personMerges !== true)
    return "outcome personMerges must be true or absent";
  if (oc.ciNotRun !== undefined && (oc.ciNotRun !== true || oc.kind !== "red"))
    return "outcome ciNotRun must be true only on a red ci outcome";
  if (oc.ciFailed !== undefined && (oc.ciFailed !== true || oc.kind !== "red"))
    return "outcome ciFailed must be true only on a red ci outcome";
  // `channel` is one of the two the contract publishes or nothing: a hand-edited `"hostt"`
  // would read as a forge post and drop the body the host was owed.
  if (oc.channel !== undefined && !HANDOFF_CHANNELS.some((channel) => channel === oc.channel))
    return `outcome channel must be one of ${HANDOFF_CHANNELS.join(" | ")}`;
  // `report` is the comment the handback step built, so it is a string or nothing.
  if (oc.report !== undefined && typeof oc.report !== "string")
    return "outcome report must be a string";
  if (oc.directReviewSwitchedOff !== undefined) {
    const problem = directReviewSwitchedOffProblem(oc.directReviewSwitchedOff);
    if (problem !== undefined) return problem;
    if (oc.kind !== "done" && oc.kind !== "error" && !(progress && oc.kind === "progress"))
      return "outcome directReviewSwitchedOff is carried only by a review record";
  }
  if (oc.directReviewSkipLanding !== undefined) {
    const problem = directReviewSkipLandingProblem(oc.directReviewSkipLanding);
    if (problem !== undefined) return problem;
    if (oc.directReviewSwitchedOff === undefined)
      return "outcome directReviewSkipLanding requires directReviewSwitchedOff";
    if (oc.kind !== "done" && oc.kind !== "error" && !(progress && oc.kind === "progress"))
      return "outcome directReviewSkipLanding is carried only by a review record";
  }
  const rawSwitchProblem = rawReviewSwitchProblem(oc, state);
  if (rawSwitchProblem !== undefined) return rawSwitchProblem;
  if (oc.kind === "done") {
    const certificate = loadedCertificate(oc.directCertificate);
    if (oc.directReviewSwitchedOff !== undefined) {
      if (
        certificate === undefined ||
        certificate.review.switchedOff !== true ||
        certificate.review.complete !== false ||
        !certificate.causes.includes("review-switched-off")
      )
        return "outcome directReviewSwitchedOff requires the matching switched-off certificate";
    } else if (certificate?.review.switchedOff === true) {
      return "outcome review.switchedOff requires directReviewSwitchedOff";
    }
  }
  // #2943 AC4 — the three counts are counts. A string there would read as a review that filed
  // findings to a bench that cannot tell `"3"` from a forged one.
  for (const field of ["findings", "proven", "unproven"] as const) {
    const v = oc[field];
    if (v !== undefined && (typeof v !== "number" || !Number.isInteger(v) || v < 0))
      return `outcome ${field} must be a non-negative integer`;
  }
  return undefined;
}

/**
 * Why `fields` are not what a running `state` step may save before it decides, or `undefined`:
 * only fields `OWNER_OF_FIELD` gives that state, each held to its outcome shape rule.
 */
export function progressProblem(
  fields: Record<string, unknown>,
  state: LeanState,
): string | undefined {
  const stray = Object.keys(fields).find((f) => OWNER_OF_FIELD[f] !== state);
  if (stray !== undefined) return `progress ${stray} is not a ${state}-owned field`;
  return outcomeProblem({ ...fields, kind: "progress" }, state, true);
}

/**
 * #2943 AC4 — the proof review's three counts, rebuilt as they were validated. Absent on
 * every step but the proof review's, which is the same fact as "no review ran".
 */
function proofCountsField(oc: Record<string, unknown>): {
  findings?: number;
  proven?: number;
  unproven?: number;
} {
  const out: { findings?: number; proven?: number; unproven?: number } = {};
  for (const field of ["findings", "proven", "unproven"] as const) {
    const v = oc[field];
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) out[field] = v;
  }
  return out;
}

/** The disclosure of a full tier `ci` excused, rebuilt from the entries the load rule checked. */
function preexistingField(oc: Record<string, unknown>): {
  preexistingFailures?: Record<string, PreexistingTierRecord>;
} {
  const rebuilt = validatedPreexistingFailures(oc.preexistingFailures);
  return rebuilt === undefined ? {} : { preexistingFailures: rebuilt };
}

/** The optional repair brief, present only when the loader admitted at least one row. */
function proofBlockingField(oc: Record<string, unknown>): {
  proofBlocking?: import("../lean-direct-fields.ts").ProofBlocking[];
} {
  const rows = buildProofBlocking(oc.proofBlocking);
  return rows === undefined ? {} : { proofBlocking: rows };
}

/**
 * The validated outcome, rebuilt field by field. Rebuilt rather than cast: `assertRun`'s
 * whole claim is that a caller can trust every field it reads, and an `as Outcome` would
 * carry an unvalidated field through as if it had been checked.
 */
export function buildOutcome(oc: Record<string, unknown>, state?: LeanState): Outcome {
  const rawSwitchProblem = rawReviewSwitchProblem(oc, state);
  if (rawSwitchProblem !== undefined) throw new Error(rawSwitchProblem);
  return {
    kind: oc.kind as string,
    ...(typeof oc.reason === "string" ? { reason: oc.reason } : {}),
    ...(typeof oc.message === "string" ? { message: oc.message } : {}),
    ...(oc.failedRules === undefined ? {} : { failedRules: [...(oc.failedRules as string[])] }),
    ...(typeof oc.prUrl === "string" ? { prUrl: oc.prUrl } : {}),
    ...(typeof oc.publishedHead === "string" ? { publishedHead: oc.publishedHead } : {}),
    ...(typeof oc.shippedHead === "string" ? { shippedHead: oc.shippedHead } : {}),
    ...(typeof oc.shippedVerified === "boolean" ? { shippedVerified: oc.shippedVerified } : {}),
    ...(typeof oc.draft === "boolean" ? { draft: oc.draft } : {}),
    ...(oc.personMerges === true ? { personMerges: true } : {}),
    ...(oc.ciNotRun === true ? { ciNotRun: true } : {}),
    ...(oc.ciFailed === true ? { ciFailed: true } : {}),
    ...(typeof oc.posted === "boolean" ? { posted: oc.posted } : {}),
    // Rebuilt beside `posted`, because the two are ONE fact — who owns the channel, and did
    // anything reach them. Dropping `channel` would read as a forge post the forge refused.
    ...(oc.channel === "host" || oc.channel === "forge" ? { channel: oc.channel } : {}),
    ...(typeof oc.report === "string" ? { report: oc.report } : {}),
    ...rowsField(validatedDispatches(oc.dispatches)),
    ...(isDirectHead(oc.directHead) ? { directHead: oc.directHead } : {}),
    // #2929 — the seeded adoption head survives the whitelist the loader runs every record
    // through, beside the kind that owns it (`adopted`, refused without it above).
    ...(typeof oc.adoptedHead === "string" && isFullCommitSha(oc.adoptedHead)
      ? { adoptedHead: oc.adoptedHead }
      : {}),
    ...(oc.directVerify === undefined ? {} : { directVerify: buildDirectVerify(oc.directVerify) }),
    ...(oc.ticketReview === undefined ? {} : { ticketReview: buildTicketReview(oc.ticketReview) }),
    ...directCertificateField(oc, state),
    ...directSalvageField(oc, state),
    ...directFindingsField(oc, state),
    ...proofBlockingField(oc),
    ...(typeof oc.directNoRepair === "string" && oc.directNoRepair !== ""
      ? { directNoRepair: oc.directNoRepair.slice(0, NO_REPAIR_MAX) }
      : {}),
    ...(oc.directResumed === true ? { directResumed: true } : {}),
    ...directMovedField(oc),
    ...prReadBackField(oc.prReadBack),
    ...directFellCauseField(oc),
    ...directTakenBackField(oc),
    ...attemptsField(oc),
    ...proofCountsField(oc),
    ...(state === "review" && (oc.kind === "done" || oc.kind === "error" || oc.kind === "progress")
      ? {
          ...directReviewSwitchedOffField(oc.directReviewSwitchedOff),
          ...directReviewSkipLandingField(oc.directReviewSkipLanding),
        }
      : {}),
    ...(oc.red === undefined ? {} : { red: buildRedRecord(oc.red) }),
    ...preexistingField(oc),
    // `ready`'s two run-level facts, at the END of the spread: the key order above is what the
    // handback key-list case pins, and a field inserted mid-list rewrites those bytes. Only
    // `ready` may carry either field, and `outcomeProblem` has refused it anywhere else BEFORE
    // this runs. The pair of `ready`'s facts is rebuilt in `state-outcome-spec-fields.ts`, which
    // canonicalises the contract through the contract's own reader rather than carrying the file's shape.
    ...derivedSpecOutcomeFields(oc),
    ...refusalFields(oc),
    ...unpreparedFields(oc),
  };
}

/** Merge saved progress, keeping the fixed arm identity even when the step later fails. */
export function mergeOutcomeProgress(
  progress: Partial<Outcome> | undefined,
  outcome: Outcome,
): Outcome {
  return { ...progress, ...outcome };
}
