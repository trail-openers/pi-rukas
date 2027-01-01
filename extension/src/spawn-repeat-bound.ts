/**
 * spawn-repeat-bound — the repeated-message bound of one reviewer child
 * (#2943), wired to the spawn's stdin, steer seam and kill.
 *
 * Split out of the spawn the way `spawn-review-bounds.ts` split the #1827 bounds:
 * the counter and its two windows are `review-repeat-detector.ts`, and this file
 * is only the plumbing that turns what it observed into a steer and an end. The
 * detector sees the stream; this module decides that a steer goes to `onSteer`
 * when the caller has one (so the lifecycle line names the source, as every
 * sibling bound's does) and to raw stdin when it has none (a lens child has no
 * seam — the same fallback `armChildBound` uses).
 *
 * Two rules the wiring inherits from #1827 and must keep:
 *
 *   - **The steer does not arm the bound.** `armBound` stands down every other
 *     supervision seam; arming it on a message meant to change the child's
 *     course would silence the supervision the steer exists to supplement.
 *   - **The end respects whichever bound armed first.** The detector's end
 *     stands down once `boundArmed()` is true: a caps kill is already in flight
 *     with its own cause, and ending the child here would race it.
 *
 * A child ended here is recorded, not merely killed: `recordRepeatEnd` stamps
 * `DispatchResult.boundedPartial` with the bound, the turns, the tokens and the
 * message the child was stuck on. It is not a `killCause`, so `failedByKill`
 * leaves the result's own `ok` alone and the child's findings travel with it —
 * the round's rules (`blocked` lanes, `isReviewIncomplete`) decide what it means.
 */

import type { ChildProcess } from "node:child_process";
import type { SteerDelivery } from "./dispatch-steer.ts";
import type { PiJsonEvent } from "./pi-event-shapes.ts";
import { isBoundedReviewerSeat } from "./review-bounds.ts";
import {
  REPEAT_BOUND_NAME,
  REPEAT_STEER_SOURCE,
  type RepeatDetector,
  createRepeatDetector,
} from "./review-repeat-detector.ts";
import { killProcessTree } from "./spawn-kill.ts";
import { noteSteer } from "./steer-reply-watch.ts";
import { traceWarn } from "./trace.ts";
import type { DispatchResult } from "./types.ts";

/** What the record needs that the spawn owns: the child's own counters, and the
 *  last message it emitted (which the detector already holds; `running` is the
 *  spawn's live turn/token state). */
export interface RepeatBoundDeps {
  child: ChildProcess;
  role: string;
  /** #2969 — the named reviewer seat: a child dispatched under a worker role that IS a
   *  reviewer (the lean proof reviewer writes its checks, so it runs as `developer`). Set
   *  by that one dispatch; no other child carries it. */
  reviewerSeat?: true;
  /** The driver's steer seam, when the caller has one. */
  onSteer?: SteerDelivery;
  /** The child's stdin, for the steer when the caller has no steer seam. A lens child is
   *  the case this exists for: AC1's criterion is steer-then-end, and an implementation
   *  that skips the steer for the caller without a seam quietly cuts those children at
   *  the second window with no ask ever landing. The same fallback `armChildBound` uses. */
  writeSteer: (message: string) => void;
  /** A KILLING bound has armed: the child is already being ended, so this one
   *  stands down rather than racing it. */
  boundArmed: () => boolean;
  /** Arm it — the end of this child is decided, so the advisories stand down. */
  armBound: () => void;
  /** The child's own turn and token tally at the end. */
  usage: () => { turns: number; tokens: number };
  /** The wall clock the child's OWN run bound was given, ms — the number the
   *  operator tuned. Reported beside a repeat end so the report says "bounded at
   *  18 min after 212 turns" rather than making the operator reconstruct it. Absent
   *  when the spawn armed no bound, which is disclosed as "no bound" rather than 0. */
  boundMs?: number;
  /** #1847 — the ONE liveness predicate; a dead child has nothing to end. */
  exited: () => boolean;
}

export interface RepeatBound {
  /** True when this spawn carries the bound at all (a reviewer role, caps on).
   *  False means `observe` does nothing, so the call site stays unconditional. */
  readonly active: boolean;
  /** Feed one parsed child event. Never throws: the caller runs it on the hot
   *  stdout path, where an escaping throw costs the child its whole stream. */
  observe(event: PiJsonEvent): void;
  /** Fold what the bound decided into the result, after the attribution passes.
   *  A no-op when the bound never ended the child. */
  apply(result: DispatchResult, appendStderr: (s: string) => void): void;
}

/**
 * The record the run bounds stamp for a reviewer they ended (#2943, AC2).
 *
 * `applyChildBound` stamps `killCause = "child-bound"` and `killBudgetMs`, and
 * the token tracker's owner stamps `tokenBudget`, but neither names the turns,
 * the tokens or the message the child was holding — which are the numbers the
 * operator retunes a bound against. This reads what those passes already wrote
 * rather than re-measuring the child: a record taken from the cause the spawn
 * attributed cannot disagree with the cause the report shows beside it.
 *
 * Returns nothing (and writes nothing) for a role the reviewer bounds do not
 * cover, and for a child no run bound ended — a clean end, or a child whose
 * `ok` collapsed for a reason no bound owns. A child this file's own bound ended
 * keeps its `"repeat"` record: the two are never both stamped on one result.
 *
 * The record is written whether or not the child still looks successful: a
 * reviewer whose `agent_end` arrived inside the bound's grace keeps `ok: true`
 * and still ran past the ceiling the operator set, and the report has to say so
 * either way. Keeping its findings is the caller's judgement, not this one.
 */
export function applyRunBoundPartial(
  result: DispatchResult,
  deps: {
    role: string;
    reviewerSeat?: true;
    usage: () => { turns: number; tokens: number };
  },
): void {
  if (!isBoundedReviewerSeat(deps.role, deps)) return;
  if (result.boundedPartial !== undefined) return;
  const bound = runBoundOf(result);
  if (bound === undefined) return;
  const usage = deps.usage();
  result.boundedPartial = {
    bound,
    turns: usage.turns,
    tokens: usage.tokens,
    ...(result.killBudgetMs === undefined || result.killBudgetMs <= 0
      ? {}
      : { budgetMs: result.killBudgetMs }),
    ...(result.tokenBudget === undefined ? {} : { budgetTokens: result.tokenBudget.budget }),
    ...(result.text === undefined || result.text.trim() === ""
      ? {}
      : { lastMessage: clip(result.text) }),
  };
}

/**
 * Did a STALL-shaped bound END this child while it was working? (#2943 AC2)
 *
 * The lane-blocking half of the two questions this predicate answers — "is this
 * result a bounded partial?" is `runBoundOf`, below. They are deliberately NOT the
 * same set. A lane is blocked when it never had the chance to give a verdict, and a
 * child that hit its own cumulative token ceiling had every chance: it was writing
 * its review when the ceiling cut it, and #952 keeps that prose as a partial review
 * (`selfInflictedCap` in lens-review-child-failure.ts). Counting `token-budget` here
 * turns a cap-killed reviewer that produced prose and findings into a blocked lane —
 * REVIEW_INCOMPLETE over a review that was under way — and, because the bounded
 * reason is chosen first, it also pre-empts the provider clause, so a lane whose
 * prompt its provider refused loses the one actionable sentence the operator has.
 * `loop` and `review-skill-reread` stay out for the same reason `applyRunBoundPartial`
 * leaves them alone: each is its own diagnosis, with its own evidence rule.
 */
const STALLED_LANE_ENDS: readonly DispatchResult["killCause"][] = [
  "child-bound",
  "inactivity",
  "tool-inactivity",
  "no-progress",
  "stall",
];

/** The names `boundedPartial.bound` may carry (types.ts): what ended the child.
 *  Derived here, once, from the two sets that already own the vocabulary —
 *  `REPEAT_BOUND_NAME` from `review-repeat-detector.ts` and the stalled-lane ends
 *  below — plus `token-budget`, whose record is the AC4 disclosure even though it is
 *  NOT a stalled lane. An open `string` arm let a typo name a bound that no bound
 *  ever stamps, and the report printed it to the operator as a harness decision. */
export type BoundedBound =
  | typeof REPEAT_BOUND_NAME
  | (typeof STALLED_LANE_ENDS)[number]
  | "token-budget"
  | "tool-call-cap";

export function boundedLaneEnd(cause: DispatchResult["killCause"] | undefined): boolean {
  return cause !== undefined && STALLED_LANE_ENDS.includes(cause);
}

/** Which run bound ended this child, from the cause the attribution passes wrote;
 *  undefined when none of them did. The members are the ones a bound ENDS a child
 *  with — a `loop` or `review-skill-reread` kill is its own diagnosis, and a child
 *  ended by either has already had its record stamped by the supervisor that owns it.
 *  `token-budget` STAYS in this set: the record is the AC4 disclosure of which bound
 *  cut the child and what it cost, and it is orthogonal to whether the lane counts
 *  as reviewed (`boundedLaneEnd`, above). */
function runBoundOf(result: DispatchResult): BoundedBound | undefined {
  switch (result.killCause) {
    case "child-bound":
      return "child-bound";
    case "tool-call-cap":
      return "tool-call-cap";
    case "token-budget":
      return "token-budget";
    case "inactivity":
      return "inactivity";
    case "tool-inactivity":
      return "tool-inactivity";
    case "no-progress":
      return "no-progress";
    case "stall":
      return "stall";
    default:
      return undefined;
  }
}

export function wireRepeatBound(deps: RepeatBoundDeps): RepeatBound {
  const active = isBoundedReviewerSeat(deps.role, deps);
  if (!active) {
    return {
      active: false,
      observe: () => undefined,
      apply: () => undefined,
    };
  }
  const detector: RepeatDetector = createRepeatDetector();
  let endedAt: { turns: number } | undefined;
  return {
    active: true,
    observe: (event) => {
      const ev = detector.observe(event);
      if (ev === null) return;
      if (deps.exited()) return;
      if (ev.kind === "steer") {
        try {
          if (deps.onSteer) deps.onSteer(ev.text, REPEAT_STEER_SOURCE);
          else {
            deps.writeSteer(ev.text);
            noteSteer(deps.child.stdin, ev.text, REPEAT_STEER_SOURCE);
          }
        } catch {
          /* child already gone — the end below still fires when its window lands */
        }
        return;
      }
      // #1827 ordering, copied from the re-read cap: a killing bound that has
      // already armed owns this child's end and its cause is on its way.
      if (deps.boundArmed()) return;
      endedAt = { turns: ev.turns };
      deps.armBound();
      try {
        killProcessTree(deps.child);
      } catch (err) {
        traceWarn(`review-repeat killProcessTree failed: ${String(err)}`);
      }
    },
    apply: (result, appendStderr) => {
      if (endedAt === undefined) return;
      const usage = deps.usage();
      const held = detector.lastText();
      result.boundedPartial = {
        bound: REPEAT_BOUND_NAME,
        turns: usage.turns,
        tokens: usage.tokens,
        unchangedTurns: endedAt.turns,
        ...(deps.boundMs === undefined || deps.boundMs <= 0 ? {} : { budgetMs: deps.boundMs }),
        ...(held === undefined ? {} : { lastMessage: clip(held) }),
      };
      appendStderr(
        `\n[pi-rukas] ended the reviewer: it repeated one assistant message for ${String(endedAt.turns)} turns (steered once, then ended; override: PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS / PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS)`,
      );
    },
  };
}

/** The child's own words, kept short enough to travel in a report. It is display
 *  text for the operator and nothing parses it, so clipping is not a judgement
 *  about the child's content. */
export const REPEAT_LAST_MESSAGE_MAX = 400;

export function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= REPEAT_LAST_MESSAGE_MAX
    ? oneLine
    : `${oneLine.slice(0, REPEAT_LAST_MESSAGE_MAX - 1)}…`;
}
