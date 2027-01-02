import { redactClip } from "../decision-log.ts";
import { execp } from "../exec.ts";
/**
 * lean/handback — the step that tells the operator what the run still needs.
 *
 * A run reaches `handback` when its gate said red twice, when CI disagreed twice, when the land gate refused,
 * when `specify`'s child could not prove a criterion red, or when a handler threw. What is left is a sentence
 * on the issue built from the record: what failed, the frozen contract, and where the work is.
 *
 * It NEVER throws: a comment that failed to post is information in the record, not a reason to change the
 * verdict.
 */
import { readyFromLog, readyLines } from "../lean-direct-attempts-ready.ts";
import { gateVerifiedHead } from "../lean-direct-land.ts";
import {
  directFindingRows,
  directReviewCause,
  directReviewSkipArm,
} from "../lean-direct-review-switch.ts";
import {
  directFellCause,
  directFellReason,
  directTakenBackLines,
  endedBy,
  refusedByReady,
} from "../lean-handback-cause.ts";
import { landHeldCause } from "../lean-land-review.ts";
import { unpreparedLines } from "../lean-unprepared.ts";
import { assertSafeRef } from "../worktree-loss.ts";
import { isBaseConflictReason } from "./ci-base-conflict.ts";
import type { HandlerCtx } from "./engine.ts";
import { handbackHeads, newestDecidedWorkStep } from "./handback-heads.ts";
import { originBranchHead } from "./handback-rewind.ts";
import { type RecordedPr, recordedPrLine, unaskedPr } from "./recorded-pr.ts";
import type { Outcome, Step } from "./state.ts";
import { fenceText } from "./text-fence.ts";

/** A reason line long enough to be a wall is not a comment a human reads. */
const REASON_CLIP = 2000;
const LABEL_REASON_CLIP = 500;
/** Why a handback that found no head to certify moved nothing. */
const NOTHING_MOVED = "no verified head was recorded, so nothing was moved";
/** The `Branch:` line, or nothing when the branch is not a printable ref. */
function branchLine(branch: string): string[] {
  try {
    assertSafeRef(branch);
  } catch {
    return [];
  }
  return [`Branch: \`${branch}\``];
}

/** The newest DECIDED step of `state` whose outcome carries a reason. */
function newestReason(steps: Step[], state: "ci", kind: "red" | "green") {
  let found: string | undefined;
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.state !== state || step.outcome?.kind !== kind) continue;
    const reason = step.outcome.reason ?? step.outcome.message;
    if (typeof reason !== "string" || reason.trim() === "") continue;
    found = reason;
    break;
  }
  return found;
}

/** Why the run is ending, in the record's own words. */
function terminalCause(steps: Step[]): string | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const oc = steps[i]?.outcome;
    if (oc?.kind !== "error") continue;
    const message = oc.message ?? oc.reason;
    if (typeof message !== "string" || message.trim() === "") continue;
    return message;
  }
  return undefined;
}

/**
 * Why the run is ending, in the record's own words. The order is the order of USEFULNESS, not
 * recency: what the run's own gate complained about is what a developer can act on.
 *
 * A direct fall-through keeps its step reason FIRST and the fold cause is APPENDED: the two facts
 * answer different questions — why the step ended, and what the fold saw when it did — and either
 * alone is a worse comment than both. Each half is clipped to {@link REASON_CLIP} on its OWN before
 * the join, so a wall of a reason cannot clip the appended cause away. Every other reading is a
 * single choice: the first that has something to say speaks, and the rest stay silent.
 */
export function neededFromLog(
  steps: Step[],
  onOrigin?: string,
  opts: { includeFindingRows?: boolean } = {},
): string {
  // The direct step's own reason and the fold cause beside it: reason first, cause appended — each
  // clipped to the budget on its OWN, so a wall of a reason cannot push the appended cause past the
  // clip and away from the comment entirely.
  const fell = [directFellReason(steps), directFellCause(steps)]
    .filter((s): s is string => s !== undefined)
    .map((s) => (s.length > REASON_CLIP ? `${s.slice(0, REASON_CLIP)}…` : s))
    .join("; ");
  const ready = readyFromLog(steps);
  const ciRed = newestReason(steps, "ci", "red");
  const ciGreen = newestReason(steps, "ci", "green");
  const terminal = terminalCause(steps);
  const landCause = landHeldCause(steps, newestDecidedWorkStep(steps));
  const reviewCause = directReviewCause(steps, onOrigin, opts);
  // A land refusal and the review's draft explanation answer different questions. Keep both when
  // they coexist; the review wording leads so the existing draft contract is not displaced.
  const landAndReview =
    landCause === undefined
      ? undefined
      : reviewCause === undefined || reviewCause === landCause || landCause.includes(reviewCause)
        ? landCause
        : `${reviewCause}; ${landCause}`;
  const reason =
    // A decided land refusal is the run's own final cause, even when an earlier round was red.
    landAndReview ??
    // A base conflict is the restart instruction, not a reason to discard the route's summary.
    (ciRed !== undefined && isBaseConflictReason(ciRed) ? ciRed : undefined) ??
    // A run of the `attempts` mode ends on its verdict, whatever step ended it.
    (ready === undefined ? undefined : readyLines(ready).join("\n")) ??
    reviewCause ??
    endedBy(steps) ??
    // After `endedBy`: an unprepared run's `no-runner` line stays the wording `test-lean-unprepared-run.ts` pins.
    // The fall-through's reason with its fold cause appended when one was recorded — before these
    // readers the comment printed the generic fallback for a fall-through whose cause the run HAD.
    (fell === "" ? undefined : fell) ??
    refusedByReady(steps) ??
    ciRed ??
    ciGreen ??
    terminal ??
    "the run ended without recording why";
  // A skipped review must not displace a later CI or infrastructure answer. Keep those causes
  // beside the arm disclosure instead of letting the review's early return hide them.
  const extraCauses: string[] = [];
  const review = [...steps].reverse().find((s) => s.state === "review" && s.outcome !== undefined);
  if (directReviewSkipArm(review?.outcome) !== undefined) {
    const later = steps.slice(review === undefined ? 0 : steps.lastIndexOf(review) + 1);
    const reviewError =
      review?.outcome?.kind === "error"
        ? (review.outcome.message ?? review.outcome.reason)
        : undefined;
    for (const cause of [
      newestReason(later, "ci", "red"),
      newestReason(later, "ci", "green"),
      terminalCause(later),
      reviewError,
      reviewCause,
    ]) {
      if (cause !== undefined && !reason.includes(cause) && !extraCauses.includes(cause))
        extraCauses.push(cause);
    }
  }
  // What the run's folds took back as protected (#3269) is APPENDED to whichever reason spoke —
  // never a reason of its own, so a red CI or a ready refusal after a delivered run keeps its words.
  return [[reason, ...extraCauses].join("; "), ...directTakenBackLines(steps)].join("\n");
}

/** The comment body: what is needed, and where the work is. */
export function handbackBody(
  issue: number,
  opts: {
    needed: string;
    branch: string;
    pr: RecordedPr;
    heads?: Heads;
    /** Individually clipped rows to render beside, rather than inside, the bounded reason. */
    findingRows?: readonly string[];
  },
): string {
  // The rows are already bounded individually; this fence must not clip the list as a whole.
  const findingText = opts.findingRows?.join("\n") ?? "";
  return [
    `work-lean: issue #${issue} is handed back — this is still needed:`,
    "",
    "## ⏸ Cap hit — needs human attention",
    "",
    "### What was attempted",
    "",
    fenceText(opts.needed, REASON_CLIP),
    ...(findingText === "" ? [] : ["", fenceText(findingText, findingText.length)]),
    "",
    "### Inspect further",
    "",
    ...(headLines(opts.heads) ?? []),
    ...branchLine(opts.branch),
    recordedPrLine(opts.pr),
  ].join("\n");
}

/**
 * The head lines of the comment, or `undefined` when this run has nothing to say about heads. Where there IS a
 * head, both halves are stated whether or not the rewind landed.
 */
function headLines(heads: Heads | undefined): string[] | undefined {
  if (heads === undefined) return undefined;
  const lines: string[] = [];
  if (heads.shippedHead !== undefined)
    lines.push(
      `Shipped head: \`${heads.shippedHead}\` (${heads.shippedVerified === true ? "verified" : "NOT verified"})`,
    );
  // A step that moved nothing still owes the operator why the head it shipped was never certified.
  if (heads.unshippedReason !== undefined)
    lines.push(`Why nothing was moved: ${heads.unshippedReason}`);
  if (lines.length === 0) return undefined;
  return [...lines, ""];
}

/** The head facts of one handback, in the shape the comment reads them. */
interface Heads {
  /** True when the rule spoke for this handback, whether or not it read a head. */
  render: boolean;
  /** The head origin's branch holds as this step read it, after any move. */
  shippedHead?: string;
  /** Whether that head is one the run's own gate certified. */
  shippedVerified?: boolean;
  /** Why the head did not ship, or why nothing moved at all, in the rewind's words. */
  unshippedReason?: string;
}

/**
 * The head facts one handback records, from the head origin holds. Nothing moves on this route; the
 * exact-head gate reader decides whether that head was certified, and `why` says why nothing was moved.
 */
function headFacts(steps: Step[], originHead: string | undefined, why: string | undefined): Heads {
  if (originHead === undefined) return { render: false };
  return {
    render: true,
    shippedHead: originHead,
    shippedVerified: gateVerifiedHead(steps, originHead, true),
    ...(why === undefined ? {} : { unshippedReason: why }),
  };
}

/**
 * The `handback` step. Always `done`; never throws.
 *
 * `post` is the seam the test drives: production hands it `postHandback`. On the host channel the caller passes
 * a post that posts nothing, so `posted` is false with `channel: "host"`.
 */
export async function handbackOutcome(
  ctx: HandlerCtx,
  post: (repoRoot: string, issue: number, body: string) => Promise<void>,
  /** Where origin's branch stands, read by this step. Seam for the test to drive. */
  readOrigin: (
    ctx: Pick<HandlerCtx, "repoRoot" | "issue" | "run">,
  ) => Promise<string | undefined> = (ctx) => originBranchHead(execp, ctx),
  /** The recorded PR as the forge answers for it; without it the comment says that nobody asked. */
  recorded: Promise<RecordedPr> = Promise.resolve(unaskedPr(ctx.steps)),
  /** The forge label leg, called only after a successful comment post. */
  label?: (repoRoot: string, issue: number) => Promise<"applied" | "issue-closed" | undefined>,
): Promise<Outcome> {
  let body: string | undefined;
  try {
    // This step never throws, so a body that failed to build is reported like a refused post.
    const heads = handbackHeads(ctx.steps);
    // Nothing moves on this route: origin is read, and the comment says what it holds, uncertified. The
    // draft-publish arm takes no read: nothing moved, and origin is never asked.
    let originHead: string | undefined;
    let onOrigin: string | undefined;
    let noHeadReason: string | undefined;
    if (heads.applies && heads.shippedHead === undefined) {
      onOrigin = await readOrigin(ctx);
      originHead = onOrigin ?? heads.fallbackHead;
      // This answers why the head origin holds was never certified.
      noHeadReason = handbackHeads(ctx.steps, onOrigin).reason;
    }
    // The draft-publish arm's facts are the run's own publish record, so an unreadable origin cannot swallow
    // the line that says the head is unverified.
    const facts: Heads = heads.shippedHead
      ? {
          render: true,
          shippedHead: heads.shippedHead,
          shippedVerified: heads.shippedVerified === true,
        }
      : headFacts(ctx.steps, originHead, noHeadReason ?? NOTHING_MOVED);
    const { render } = facts;
    const findingRows = directFindingRows(ctx.steps);
    const inlineNeeded = neededFromLog(ctx.steps, onOrigin);
    // Keep the ordinary comment byte-for-byte when it fits. Only a wall of individually clipped
    // rows moves to its own fence, so the ordinary reason clip cannot erase later findings.
    const separateFindings = findingRows.length > 0 && inlineNeeded.length > REASON_CLIP;
    const needed = separateFindings
      ? neededFromLog(ctx.steps, onOrigin, { includeFindingRows: false })
      : inlineNeeded;
    body = handbackBody(ctx.issue, {
      needed,
      branch: ctx.run.branch,
      pr: await recorded,
      ...(render ? { heads: facts } : {}),
      ...(separateFindings ? { findingRows } : {}),
    });
    // First, so no clip of the report cuts it.
    body = [...unpreparedLines(ctx.steps), body].join("\n");
    await post(ctx.repoRoot, ctx.issue, body);
    let labelFields: Partial<Outcome> = {};
    if (label !== undefined) {
      try {
        const labelResult = await label(ctx.repoRoot, ctx.issue);
        if (labelResult === "issue-closed") {
          labelFields = { attention: "issue-closed" };
        } else if (labelResult === "applied") {
          labelFields = { labelAttempted: true, labelApplied: true };
        } else {
          labelFields = {
            labelAttempted: true,
            labelApplied: false,
            labelReason: redactClip("label leg returned no verified result", LABEL_REASON_CLIP),
          };
        }
      } catch (err) {
        labelFields = {
          labelAttempted: true,
          labelApplied: false,
          labelReason: redactClip((err as Error)?.message || String(err), LABEL_REASON_CLIP),
        };
      }
    }
    // `posted: true` is the only place the claim lives: the kind is `done` either way. The record carries the
    // shipped head and its verdict only; the rewind's reason is printed in the comment and recorded nowhere else.
    return {
      kind: "done",
      reason: "handback comment posted",
      posted: true,
      report: body,
      ...labelFields,
      ...(facts.shippedHead === undefined
        ? {}
        : { shippedHead: facts.shippedHead, shippedVerified: facts.shippedVerified }),
    };
  } catch (err) {
    // The run ends here either way; the record says whether anyone was told.
    return {
      kind: "done",
      posted: false,
      reason: `handback comment NOT posted: ${(err as Error)?.message || String(err)}`,
      ...(body === undefined ? {} : { report: body }),
    };
  }
}
