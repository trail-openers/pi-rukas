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
import {
  directFellCause,
  directFellReason,
  endedBy,
  refusedByReady,
} from "../lean-handback-cause.ts";
import { unpreparedLines } from "../lean-unprepared.ts";
import { assertSafeRef } from "../worktree-loss.ts";
import type { HandlerCtx } from "./engine.ts";
import { handbackHeads, newestDecidedWorkStep } from "./handback-heads.ts";
import { validPrUrl } from "./state-outcome.ts";
import { type Outcome, type Step, newestDecided } from "./state.ts";
import { fenceText } from "./text-fence.ts";

/** A reason line long enough to be a wall is not a comment a human reads. */
const REASON_CLIP = 2000;
/** What a handback after a publish says about the head: no separate review ran, so it stays a draft. */
const NO_REVIEW = "no separate review was done on the published head, so it stays a draft";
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

/** The reason `land` refused, when `land` is the newest work step: what the comment says about the merge. */
function landRefusedCause(steps: Step[]): string | undefined {
  const newest = newestDecidedWorkStep(steps);
  if (newest?.state !== "land" || newest.outcome?.kind !== "refused") return undefined;
  return newest.outcome.reason;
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
export function neededFromLog(steps: Step[]): string {
  // The direct step's own reason and the fold cause beside it: reason first, cause appended — each
  // clipped to the budget on its OWN, so a wall of a reason cannot push the appended cause past the
  // clip and away from the comment entirely.
  const fell = [directFellReason(steps), directFellCause(steps)]
    .filter((s): s is string => s !== undefined)
    .map((s) => (s.length > REASON_CLIP ? `${s.slice(0, REASON_CLIP)}…` : s))
    .join("; ");
  const reason =
    landRefusedCause(steps) ??
    endedBy(steps) ??
    // After `endedBy`: an unprepared run's `no-runner` line stays the wording `test-lean-unprepared-run.ts` pins.
    // The fall-through's reason with its fold cause appended when one was recorded — before these
    // readers the comment printed the generic fallback for a fall-through whose cause the run HAD.
    (fell === "" ? undefined : fell) ??
    refusedByReady(steps) ??
    newestReason(steps, "ci", "red") ??
    newestReason(steps, "ci", "green") ??
    terminalCause(steps) ??
    (newestDecided(steps, "publish") === undefined ? undefined : NO_REVIEW) ??
    "the run ended without recording why";
  return reason;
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

/** The comment body: what is needed, and where the work is. */
export function handbackBody(
  issue: number,
  opts: {
    needed: string;
    branch: string;
    prUrl?: string;
    shippedHead?: string;
  },
): string {
  return [
    `work-lean: issue #${issue} is handed back — this is still needed:`,
    "",
    fenceText(opts.needed, REASON_CLIP),
    "",
    ...(opts.shippedHead === undefined
      ? []
      : [`Shipped head: \`${opts.shippedHead}\` (NOT verified: no separate review was done)`, ""]),
    ...branchLine(opts.branch),
    `PR: ${opts.prUrl ?? "no PR yet"}`,
  ].join("\n");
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
): Promise<Outcome> {
  let body: string | undefined;
  try {
    // This step never throws, so a body that failed to build is reported like a refused post.
    const prUrl = prUrlFromLog(ctx.steps);
    // The head the run published is the one it names, unverified: nothing moves on this route.
    const heads = handbackHeads(ctx.steps);
    body = handbackBody(ctx.issue, {
      needed: neededFromLog(ctx.steps),
      branch: ctx.run.branch,
      ...(prUrl === undefined ? {} : { prUrl }),
      ...(heads.shippedHead === undefined ? {} : { shippedHead: heads.shippedHead }),
    });
    // First, so no clip of the report cuts it.
    body = [...unpreparedLines(ctx.steps), body].join("\n");
    await post(ctx.repoRoot, ctx.issue, body);
    // `posted: true` is the only place the claim lives: the kind is `done` either way.
    return {
      kind: "done",
      reason: "handback comment posted",
      posted: true,
      report: body,
      ...(heads.shippedHead === undefined
        ? {}
        : { shippedHead: heads.shippedHead, shippedVerified: false }),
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
