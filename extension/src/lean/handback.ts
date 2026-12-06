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
import { directReviewCause } from "../lean-direct-review-switch.ts";
import { endedBy } from "../lean-handback-cause.ts";
import { landHeldCause } from "../lean-land-review.ts";
import { unpreparedLines } from "../lean-unprepared.ts";
import { assertSafeRef } from "../worktree-loss.ts";
import type { HandlerCtx } from "./engine.ts";
import { handbackHeads, newestDecidedWorkStep } from "./handback-heads.ts";
import { originBranchHead } from "./handback-rewind.ts";
import { validPrUrl } from "./state-outcome.ts";
import type { Outcome, Step } from "./state.ts";
import { fenceText } from "./text-fence.ts";

/** A reason line long enough to be a wall is not a comment a human reads. */
const REASON_CLIP = 2000;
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
 */
export function neededFromLog(steps: Step[], onOrigin?: string): string {
  const reason =
    directReviewCause(steps, onOrigin) ??
    landHeldCause(steps, newestDecidedWorkStep(steps)) ??
    endedBy(steps) ??
    newestReason(steps, "ci", "red") ??
    newestReason(steps, "ci", "green") ??
    terminalCause(steps) ??
    "the run ended without recording why";
  return reason.length > REASON_CLIP ? `${reason.slice(0, REASON_CLIP)}…` : reason;
}

/** The PR URL the publish step recorded, or `undefined` when there is none. */
function prUrlFromLog(steps: Step[]): string | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (step?.state !== "publish") continue;
    // `Outcome.prUrl` is the one field a publish step may carry a URL in, and `state.ts` refuses to load one
    // that is not https text. Re-checked here rather than trusted.
    const url = step.outcome?.prUrl;
    const valid = validPrUrl(url);
    if (valid === undefined) continue;
    return valid;
  }
  return undefined;
}

/**
 * The newest review fix wave's range, from the saved pre-fix head to the head the wave pushed, or nothing when
 * no review recorded one. A resumed attempt whose own pass pushed no wave still carries the saved head with no
 * wave head of its own, so its range runs to the branch's head.
 */
function fixRangeLines(steps: Step[]): string[] {
  const oc = [...steps]
    .reverse()
    .find((s) => s.state === "review" && s.outcome?.preFixHead !== undefined)?.outcome;
  const pre = oc?.preFixHead;
  if (pre === undefined) return [];
  const head = oc?.review?.waves.at(-1)?.head;
  return [
    `Pre-fix head: \`${pre}\` — fix range \`${pre}..${head ?? ""}\`${head ? "" : " (to the branch's head)"}`,
    "",
  ];
}

/** The comment body: what is needed, and where the work is. */
export function handbackBody(
  issue: number,
  opts: {
    needed: string;
    branch: string;
    prUrl?: string;
    heads?: Heads;
    fixRange?: string[];
  },
): string {
  return [
    `work-lean: issue #${issue} is handed back — this is still needed:`,
    "",
    fenceText(opts.needed, REASON_CLIP),
    "",
    ...(headLines(opts.heads) ?? []),
    ...(opts.fixRange ?? []),
    ...branchLine(opts.branch),
    `PR: ${opts.prUrl ?? "no PR yet"}`,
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
 * The head facts one handback records, from the head origin holds. Nothing moves on this route, so origin's
 * head is the head that stands, uncertified, and `why` says why nothing was moved. Called only where the
 * rule applies.
 */
function headFacts(originHead: string | undefined, why: string | undefined): Heads {
  if (originHead === undefined) return { render: false };
  return {
    render: true,
    shippedHead: originHead,
    shippedVerified: false,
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
): Promise<Outcome> {
  let body: string | undefined;
  try {
    // This step never throws, so a body that failed to build is reported like a refused post.
    const prUrl = prUrlFromLog(ctx.steps);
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
      ? { render: true, shippedHead: heads.shippedHead, shippedVerified: false }
      : headFacts(originHead, noHeadReason ?? NOTHING_MOVED);
    const { render, ...record } = facts;
    body = handbackBody(ctx.issue, {
      needed: neededFromLog(ctx.steps, onOrigin),
      branch: ctx.run.branch,
      ...(prUrl === undefined ? {} : { prUrl }),
      ...(render ? { heads: facts } : {}),
      fixRange: fixRangeLines(ctx.steps),
    });
    // First, so no clip of the report cuts it.
    body = [...unpreparedLines(ctx.steps), body].join("\n");
    await post(ctx.repoRoot, ctx.issue, body);
    // `posted: true` is the only place the claim lives: the kind is `done` either way. `record` is spread
    // LAST and `render` is stripped — the record carries only what `Outcome` declares.
    return {
      kind: "done",
      reason: "handback comment posted",
      posted: true,
      report: body,
      ...record,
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
