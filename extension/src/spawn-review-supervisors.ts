/**
 * spawn-review-supervisors — the supervisors one child carries, wired to the
 * seams a spawn owns (#1827, #2943, and the generic child bounds).
 *
 * `spawn-review-bounds.ts` owns the two #1827 bounds and `spawn-repeat-bound.ts`
 * owns the #2943 one; this file only hands them the same child, the same steer
 * seam, the same one-way "a killing bound has armed" flag and the same liveness
 * predicate, and folds what they decided into the finished result. It exists
 * because `spawn.ts` sits at the §12 size cap and the four call sites below are
 * the whole of their wiring — splitting them along the child they supervise is
 * the seam, not a new abstraction: each module still answers to its own file.
 *
 * The generic tool-call cap and two-promise steer bound ride the same seam for
 * every spawn; the reviewer-only bounds remain role-gated inside their modules.
 *
 * Three orderings here are load-bearing and belong to the CALLER, not these
 * modules, so the spawn cannot get them wrong while reading its own file:
 *
 *   - generic bounds observe the raw event before progress callbacks can send
 *     an advisory steer; reviewer bounds observe the pump's late hook, so the
 *     turn that triggered a steer is never counted as its reply; and
 *   - neither ever sets `killCause` for a bound that ENDED the child with
 *     evidence kept — the re-read cap does, the post-verdict stop and the repeat
 *     bound deliberately do not (see `DispatchResult.boundedPartial`,
 *     `DispatchResult.reviewStopReason`); and
 *   - `apply` runs AFTER the cap and child-bound attribution passes, so whichever
 *     cause was recorded first stands and these two only add their own record.
 */
import type { ChildProcess } from "node:child_process";
import type { PiJsonEvent, SpawnOptions } from "./pi-event-shapes.ts";
import { isBoundedReviewerSeat } from "./review-bounds.ts";
import { wireChildBounds } from "./spawn-child-bounds.ts";
import type { RepeatBound } from "./spawn-repeat-bound.ts";
import { applyRunBoundPartial, wireRepeatBound } from "./spawn-repeat-bound.ts";
import type { ReviewBoundWiring } from "./spawn-review-bounds.ts";
import { wireReviewBounds } from "./spawn-review-bounds.ts";
import type { DispatchResult } from "./types.ts";

export interface ReviewSupervisors {
  /** Feed one parsed line to each supervisor that reads the stream. Never throws:
   *  the pump calls it on the hot stdout path, where an escaping throw costs the
   *  child its whole event stream. */
  observe(event: PiJsonEvent | null): void;
  /** Observe before progress callbacks can send an advisory steer. */
  observeEarly(event: PiJsonEvent): void;
  /** Observe the remaining supervisors after the line handler has run. */
  observeLate(event: PiJsonEvent | null): void;
  /** Fold all supervisors' decisions into the result, after the attribution
   *  passes. Each is a no-op when its bound never acted on this child. */
  apply(result: DispatchResult, appendStderr: (s: string) => void, warn: (s: string) => void): void;
}

/**
 * The reviewers' supervisors, or an inert pair.
 *
 * `wireReviewBounds` returns a wiring whose `observe` is a no-op for a role that
 * carries no bounds (`review-bounds.ts` owns that predicate), and `wireRepeatBound`
 * short-circuits the same way for a non-reviewer or a caps-off runtime — so the
 * caller wires both unconditionally and reads nothing to decide whether to.
 */
export function wireReviewSupervisors(deps: {
  child: ChildProcess;
  role: string;
  opts: Pick<
    SpawnOptions,
    | "reviewSkillPath"
    | "onSteer"
    | "verdictStop"
    | "reviewerSeat"
    | "toolCallCap"
    | "maxToolCalls"
    | "toolCallCapGraceTurns"
    | "onRawEvent"
  >;
  /** The prompt's `agent_end` arrived — the seam the post-verdict stop closes stdin through. */
  completePrompt: () => void;
  /** Arm the one-way flag: this child's end is now decided, advisories stand down. */
  armBound: () => void;
  /** The one-way flag's reader — a killing bound already owns this child's end. */
  boundArmed: () => boolean;
  /** The prompt has been answered, so advice that reaches nobody is skipped. */
  reported: () => boolean;
  /** Pi is mid-retry: the segment in hand is about to be REPLAYED, so a stop now
   *  would discard the reply rather than preserve it. */
  willRetry: () => boolean;
  /** The child's own turn and token tally at the end. */
  usage: () => { turns: number; tokens: number };
  /** The wall clock the child's own run bound was given, ms; 0 when it had none. */
  boundMs: number;
  /** #1847 — the ONE liveness predicate every supervisor of this child asks. */
  exited: () => boolean;
}): { reviewBounds: ReviewBoundWiring; supervisors: ReviewSupervisors } {
  const reviewBounds: ReviewBoundWiring = wireReviewBounds({
    child: deps.child,
    role: deps.role,
    opts: deps.opts,
    completePrompt: deps.completePrompt,
    armBound: deps.armBound,
    boundArmed: deps.boundArmed,
    reported: deps.reported,
    willRetry: deps.willRetry,
    exited: deps.exited,
  });
  const childBounds = wireChildBounds({
    child: deps.child,
    opts: deps.opts,
    armBound: deps.armBound,
    boundArmed: deps.boundArmed,
    reported: deps.reported,
    exited: deps.exited,
  });
  const repeatBound: RepeatBound = wireRepeatBound({
    child: deps.child,
    role: deps.role,
    // #2969 — the seat, beside the role: the lean proof reviewer is dispatched under `developer`
    // because it must WRITE its checks, and this is what arms the bound there.
    ...(deps.opts.reviewerSeat === undefined ? {} : { reviewerSeat: deps.opts.reviewerSeat }),
    ...(deps.opts.onSteer ? { onSteer: deps.opts.onSteer } : {}),
    // The same stdin the #1827 bounds write their wrap-up to, so a reviewer whose caller
    // has no steer seam (a lens child) still gets AC1's ask before it gets the end.
    writeSteer: (message) => {
      deps.child.stdin?.write(`${JSON.stringify({ type: "steer", message })}\n`);
    },
    boundArmed: deps.boundArmed,
    armBound: deps.armBound,
    usage: deps.usage,
    boundMs: deps.boundMs,
    exited: deps.exited,
  });
  const observeEarly = (event: PiJsonEvent): void => {
    childBounds.observe(event);
    deps.opts.onRawEvent?.(event);
  };
  const observeLate = (event: PiJsonEvent | null): void => {
    reviewBounds.observe(event);
    // The repeat bound reads the PARSED event, not just the assistant turn: it
    // has to see the tool traffic between the repeated messages to know the
    // child was working rather than hung.
    if (event !== null) repeatBound.observe(event);
  };
  return {
    reviewBounds,
    supervisors: {
      observe: (event) => {
        reviewBounds.observe(event);
        if (event !== null) repeatBound.observe(event);
        if (event !== null) childBounds.observe(event);
      },
      observeEarly,
      observeLate,
      apply: (result, appendStderr, warn) => {
        reviewBounds.apply(result, appendStderr, warn);
        repeatBound.apply(result, appendStderr);
        childBounds.apply(result, appendStderr);
        // #2943 AC2 — a reviewer a RUN bound ended keeps the findings it had
        // already reported, and the result has to say which bound, at what cost.
        // Runs last: `capKillAttribution` and `applyChildBound` have stamped the
        // cause by now, and a `repeat` end above already carries its own record.
        applyRunBoundPartial(result, {
          role: deps.role,
          ...(deps.opts.reviewerSeat === undefined ? {} : { reviewerSeat: deps.opts.reviewerSeat }),
          usage: deps.usage,
        });
        childBounds.stop();
      },
    },
  };
}
