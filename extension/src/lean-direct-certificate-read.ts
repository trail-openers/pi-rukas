import {
  type CertificateFacts,
  type DirectCertificate,
  boundedPaths,
  certify,
} from "./lean-direct-certificate.ts";
import { leanDirectCertifyEnabled } from "./lean-direct-certify-switch.ts";
import {
  type DirectVerifyRecord,
  PROOF_BLOCKING_MAX,
  buildDirectVerify,
  buildTicketReview,
  directVerifyProblem,
  isDirectHead,
} from "./lean-direct-fields.ts";
import { leanDirectLandEnabled } from "./lean-direct-land-switch.ts";
import { landableReviewHead, reviewSkipped } from "./lean-direct-land.ts";
/**
 * lean-direct-certificate-read — gathers the facts of the shadow certificate (`lean-direct-certificate.ts`,
 * #2676) around the `review` step of a run the proof review covers — a delivered direct head, or an
 * adopted one (#3041) — and puts the certificate on its outcome.
 *
 * Everything comes from values the run already holds: the `direct` step's record (or, for an adoption,
 * the seeded `adopted` verdict's head), the `publish` step's record, and what
 * the proof review left in {@link ProofFacts}. The certificate's only reads of its own are two local git
 * ones, the worktree's HEAD and the paths the range touches. No network, no forge, no child — the issue body
 * is the proof review's one forge read, which the certificate reads from the facts it was handed. The forge
 * is reached after the certificate to mark a certified head's PR ready and read that back; a skipped arm
 * first posts its required disclosure. A read
 * that fails is a fact nobody has; a gathering that fails leaves the outcome as it was, without a
 * certificate. A review that THROWS has none either, as a run killed inside it has none.
 */
import { proofBlockingRows } from "./lean-direct-proof-record.ts";
import type { ProofFinding } from "./lean-direct-proof-review-checks.ts";
import {
  type DirectReviewSwitchedOff,
  directReviewSkipPrDisclosure,
} from "./lean-direct-proof-review-switch.ts";
import { directProofReview } from "./lean-direct-proof-review.ts";
import { type Judged, findingsComment } from "./lean-direct-proof-telemetry.ts";
import { holds } from "./lean-direct-proof-weigh.ts";
import { reviewOutOfTime } from "./lean-direct-repair-room.ts";
import type { PrReadBack } from "./lean-pr-read-back.ts";
import { isUnprepared } from "./lean-unprepared.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { ReviewInfraError } from "./lean/review-errors.ts";
import { prNumberFromLog } from "./lean/review-log.ts";
import { specFor } from "./lean/spec-for.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import { specifyWorktreePath } from "./lean/specify-tree.ts";
import { type Outcome, newestDecided } from "./lean/state.ts";
import { trace } from "./trace.ts";
import { isDoctrineProsePath, isProtectedPath } from "./work-driver-doctrine.ts";

/** What the proof review leaves behind as it goes; a field it never reached is absent. */
export interface ProofFacts {
  head?: string;
  issueBody?: string;
  autoMerge?: boolean;
  /** Origin's head of the run's branch before the reviewer ran, which no later snapshot saw move. */
  origin?: string;
  refMoved?: true;
  judged?: readonly Judged[];
  /** The check files laid by this review, used to brief a repair of its proven faults. */
  checks?: ReadonlyMap<string, Buffer>;
  /** The review read every finding to its end. */
  complete?: true;
  /** The arm identity fixed when this review was skipped. */
  directReviewSwitchedOff?: DirectReviewSwitchedOff;
  /**
   * The record of the gate this review EXECUTED over the head it judged, for the run that brings no
   * gate record of its own: an adopted head's one executed reading (#3041). A direct run never
   * sets it — its gate reading lives on its `direct` step, and that record answers first.
   */
  gateRun?: DirectVerifyRecord;
}

/** The paths that decide what a later run is checked by: the run's protected set, and these. */
const isGateFile = (rel: string): boolean =>
  isProtectedPath(rel) || isDoctrineProsePath(rel) || /(^|\/)\.gitmodules$/i.test(rel);

/**
 * The one name the proof reviewer's brief gives its diff (#3011).
 *
 * A two-dot `git diff base..head` is not a branch's change: where the run's base carries commits the
 * branch does not descend from, the range pulls them in and the seat is briefed to review work nobody
 * wrote. The change the run delivered is `merge-base(base, head)..head` — the construction the merge
 * guard takes for a protected-path read (`merge-protected-paths.ts`) — so the brief reads the merge-base
 * back from git and names the range by it. The two-dot spelling stays, between the pair the driver
 * itself checked the scratch trees out at, and a git that prints no merge-base (unrelated histories, a
 * git that could not run) leaves the run's recorded `base..head`: the seat is still told the two commits
 * it is actually sitting on, never a range that silently means something else.
 */
export async function proofReviewRange(
  deps: ReviewDeps,
  repoRoot: string,
  base: string,
  head: string,
): Promise<string> {
  const mb = await gitQuiet(deps.exec, repoRoot, ["merge-base", "--end-of-options", base, head]);
  const mergeBase = mb?.stdout.trim();
  return `${mergeBase === undefined || mergeBase === "" ? base : mergeBase}..${head}`;
}

const shaOrNull = (v: unknown): string | null => (isDirectHead(v) ? v : null);

/**
 * A gate's in-memory record as a save and a load would give it back, so a certificate made in the run is
 * the one made from the run's file. What the loader refuses is `"unreadable"`, and none of it is carried.
 */
function recordOf(raw: unknown): DirectVerifyRecord | "unreadable" | undefined {
  if (raw === undefined) return undefined;
  const saved: unknown = JSON.parse(JSON.stringify(raw));
  return directVerifyProblem(saved) === undefined ? buildDirectVerify(saved) : "unreadable";
}

/** Proven findings and a red gate, alone or together, are a repair's work: its new head is gated and reviewed again. */
export const isRepairable = (causes: readonly string[]): boolean =>
  causes.length > 0 && causes.every((c) => c === "finding-remaining" || c === "gate-red");

/**
 * The `review` step: the proof review of a run the reader covers (a delivered direct head, or an
 * adopted one — #3041), which carries the shadow certificate. A run the proof review does not
 * cover has no review to run; it is refused here, named, rather than reviewed some other way.
 */
export async function certifiedReview(ctx: HandlerCtx, deps: ReviewDeps): Promise<Outcome> {
  const facts: ProofFacts = {};
  const proof = await directProofReview(ctx, deps, facts);
  if (proof === undefined)
    throw new ReviewInfraError(
      "the proof review did not run: the run has no direct head, delivered or adopted",
    );
  const skipped = proof.directReviewSwitchedOff;
  if (skipped !== undefined) await discloseSkippedReview(ctx, deps, skipped);
  let directCertificate: DirectCertificate;
  try {
    directCertificate = await gatherCertificate(ctx, deps, facts);
  } catch (err) {
    if (skipped !== undefined)
      throw new ReviewInfraError(
        `could not certify the skipped direct review: ${String((err as Error)?.message ?? err)}`,
      );
    trace(`lean/direct: no shadow certificate (${String((err as Error)?.message ?? err)})`);
    return proof;
  }
  const causes = directCertificate.causes;
  const blocking = blockingOf(facts.judged ?? []);
  // More than the record holds is not repaired: the next review could not ask about the rest again.
  const buys =
    leanDirectLandEnabled() && isRepairable(causes) && blocking.length <= PROOF_BLOCKING_MAX;
  // #3425: a repair that cannot finish before the deadline is not started. What would have bought it
  // still holds the head, so the run hands back, and the reason says why.
  const noRepair = buys ? reviewOutOfTime(ctx) : undefined;
  if (noRepair !== undefined) trace(`lean/direct: ${noRepair}`);
  const repair = buys && noRepair === undefined;
  const out: Outcome = {
    ...proof,
    ...(noRepair === undefined
      ? {}
      : {
          reason: `${proof.reason ?? "direct proof review"}; ${noRepair}`,
          directNoRepair: noRepair,
        }),
    directCertificate,
    // No rows is a red gate alone: the repair reads the gate's own words.
    ...(repair
      ? {
          proofBlocking: proofBlockingRows(blocking, facts.checks ?? new Map(), facts.judged ?? []),
        }
      : {}),
  };
  // A clean certificate, or the explicitly opted-in skipped arm, puts the PR up for merge here.
  // A later merge revocation lowers the run's grant even when the historical opt-in remains.
  if (reviewSkipped(out) && ctx.run.callerMerge !== "allowed") return out;
  if (!leanDirectLandEnabled() || landableReviewHead(out) === undefined) return out;
  const prReadBack = await markReady(ctx, deps, facts);
  return prReadBack === undefined ? out : { ...out, prReadBack };
}

/** Post a skipped arm's disclosure, or fail closed when the run cannot prove it reached the PR. */
async function discloseSkippedReview(
  ctx: HandlerCtx,
  deps: ReviewDeps,
  arm: DirectReviewSwitchedOff,
): Promise<void> {
  const number = prNumberFromLog(ctx.steps);
  const note = deps.reviewNote ?? deps.prComment;
  if (number === undefined)
    throw new ReviewInfraError("the skipped direct review has no recorded PR to disclose on");
  if (note === undefined)
    throw new ReviewInfraError("the skipped direct review has no PR disclosure seam");
  try {
    await note(ctx.repoRoot, number, directReviewSkipPrDisclosure(arm));
  } catch (err) {
    throw new ReviewInfraError(
      `could not disclose the skipped direct review on the PR: ${String((err as Error)?.message ?? err)}`,
    );
  }
}

/**
 * Marks the run's PR ready and answers what the forge then said about it. A failed mark is named and hands
 * the run back: `ci` never runs over a PR that could not be marked. A mark whose read-back gave no answer
 * does not stop the run: nothing after this step acts on the record, and `land` takes its own evidence and
 * fails closed. What it costs is the claim, since a state nobody read is reported as a draft.
 */
async function markReady(
  ctx: HandlerCtx,
  deps: ReviewDeps,
  facts: ProofFacts,
): Promise<PrReadBack | undefined> {
  if (deps.readyPr === undefined)
    throw new ReviewInfraError("the direct head is certified, but no seam marks the PR ready", []);
  try {
    const number = prNumberFromLog(ctx.steps);
    if (number === undefined) throw new Error("the step log records no PR");
    const listed = findingsComment(facts.judged ?? []);
    return await deps.readyPr(ctx.repoRoot, number, listed);
  } catch (err) {
    throw new ReviewInfraError(
      `could not mark the certified direct head's PR ready: ${(err as Error)?.message ?? String(err)}`,
      [],
    );
  }
}

/** The certificate from the run's records and `facts`, including a recorded skipped arm. */
export async function gatherCertificate(
  ctx: HandlerCtx,
  deps: ReviewDeps,
  facts: ProofFacts,
): Promise<DirectCertificate> {
  const { repoRoot, issue } = ctx;
  const direct = newestDecided(ctx.steps, "direct")?.outcome;
  // An adopted run has no `direct` step at all — its one head is the seeded `adopted` verdict's
  // (#3041), the same field `landableHead` names for the land readers. A direct run's head still
  // comes from its delivered step alone; the two heads never coexist on one log.
  const runHead = direct?.directHead ?? newestDecided(ctx.steps, "ready")?.outcome?.adoptedHead;
  const { judged = [] } = facts;
  const switchedOff = facts.directReviewSwitchedOff !== undefined;
  const ticket = direct === undefined ? undefined : buildTicketReview(direct.ticketReview);
  const ticketRequired =
    direct?.kind === "delivered" && direct.directHead !== undefined && !isUnprepared(ctx.steps);
  const head = shaOrNull(facts.head);
  // The direct record is about the direct head alone. An adopted run brings no
  // direct record at all: what it has is the gate this review EXECUTED over the head it judged
  // (`facts.gateRun`, #3041), and a head no gate of the run executed over stays withheld — the
  // certificate's evidence is the run's own, never the caller's.
  // A `direct` step's record answers first, even when it is null — a present-but-null record is
  // unreadable, not absent; only a run with no direct step reaches for the adopted gate reading.
  const read = recordOf(direct ? direct.directVerify : facts.gateRun);
  const gate = read === "unreadable" ? undefined : read;
  const git = (cwd: string, argv: string[]) => gitQuiet(deps.exec, cwd, argv);
  const worktree = await git(specifyWorktreePath(repoRoot, issue), ["rev-parse", "HEAD"]);
  const range = ["diff", "--name-only", "--no-renames", "-z", ctx.run.baseSha, head ?? ""];
  const touched = head === null ? undefined : await git(repoRoot, range);
  const severe = judged.filter((j) => ["CRITICAL", "HIGH"].includes(j.finding.severity));
  const blocking = blockingOf(judged).length;
  return certify({
    head,
    gate: {
      from: "direct",
      head: shaOrNull(gate?.verifiedHead),
      verdict: read === "unreadable" ? read : (gate?.verdict ?? "absent"),
      cut: gate?.wallCut === true,
      certifySwitchedOff: !leanDirectCertifyEnabled(),
      legSeconds: gate?.legSeconds ?? null,
      roster: gate?.roster ?? null,
    },
    criteria: criteriaOf(ctx, facts.issueBody, gate),
    review: {
      switchedOff,
      // The step is done when the switch skips it; switchedOff, not this flag, tells the host
      // that no reviewer judged the head. A missing required ticket review still withholds.
      complete:
        (!ticketRequired || ticket !== undefined) && (switchedOff || facts.complete === true),
      refMoved: facts.refMoved === true,
      blocking,
      unproven: severe.filter((j) => !j.verdict.proven).length,
      refused: judged.filter((j) => j.verdict.refused === true).length,
      witnesses: null,
    },
    autoMerge: facts.autoMerge ?? null,
    authorAllowed: null,
    gateFiles:
      touched === undefined ? null : boundedPaths(touched.stdout.split("\0").filter(isGateFile)),
    shas: {
      direct: shaOrNull(runHead),
      gate: shaOrNull(gate?.verifiedHead),
      reviewed: shaOrNull(facts.head),
      published: shaOrNull(newestDecided(ctx.steps, "publish")?.outcome?.publishedHead),
      origin: shaOrNull(facts.origin),
      worktree: shaOrNull(worktree?.stdout.trim()),
      pr: null,
    },
  });
}

/** The findings that block: HIGH or above, proven at the head, and not one that all readers would list. Green at
 *  the base is a regression; red there, or a check the base cannot even load, is something the issue asks
 *  for that the change does not do. An earlier finding still red at the head goes on blocking. */
export function blockingOf(judged: readonly Judged[]): ProofFinding[] {
  return judged.filter(holds).map((j) => j.finding);
}

/** The spec's criteria against the gate's two maps. */
function criteriaOf(
  ctx: HandlerCtx,
  issueBody: string | undefined,
  gate: DirectVerifyRecord | undefined,
): CertificateFacts["criteria"] {
  const read = issueBody === undefined ? undefined : specFor(issueBody, ctx.run);
  if (read === undefined || !read.ok) return null;
  const of = (kind: string) => read.spec.criteria.filter((c) => c.verify === kind);
  return {
    commands: Object.fromEntries(
      of("command").map(({ id }) => [
        id,
        gate?.commandCriteria?.[id] !== undefined
          ? "passed"
          : gate?.commandNotRunnable?.[id] !== undefined
            ? "not-run"
            : "unrecorded",
      ]),
    ),
    manual: of("manual").length,
    test: of("test").length,
  };
}
