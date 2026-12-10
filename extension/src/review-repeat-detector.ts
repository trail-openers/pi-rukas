/**
 * review-repeat-detector — the third structural bound on a reviewer child: an
 * assistant message that never changes (#2943).
 *
 * The field shape: a reviewer writes one orientation sentence and then spends
 * hundreds of turns re-running probes under it. Neither existing repetition
 * detector sees it. `loop-detector.ts` keys on the (tool, args) fingerprint and
 * `loop-detector-success.ts` on a tool RESULT, so a child that varies its probe
 * every turn trips neither; `child-progress.ts` DOES key on the assistant's last
 * text, but any tool result marks progress, so the alternating probe/prose shape
 * resets its window every cycle and its arm (time-based, off by default) never
 * accumulates. The one signal the shape leaves behind is the assistant's own
 * last text, unchanged, across consecutive turns regardless of what ran in
 * between.
 *
 * The escalation is the shape every sibling bound uses — steer, then end:
 *
 *   1. at the first window's worth of unchanged turns, ONE steer telling the
 *      reviewer to report from what it has read. It is ADVISORY: it does not arm
 *      the bound, so the other supervision seams keep working (the #1827 rule for
 *      a steer whose whole purpose is to get the child to change course — and the
 *      steer often works, the reviewer files its findings and carries on).
 *   2. the second window's worth of unchanged turns past that, the child is ENDED.
 *
 * Which is what a reviewer at its bound never got: a bound fires on the clock and
 * the child had nothing to say for itself, while a wanderer keeps emitting, so no
 * silence detector fires on it either.
 *
 * The reviewer role list is `review-bounds.ts`'s (`isReviewerRole`) — one list, so a
 * role cannot be bounded by one seam and exempted by another. The bound is bounded by
 * the SEAT and nothing else: a reviewer whose child carries no skill path and no
 * `verdictStop` opt-in still holds one message for hundreds of turns, and the other two
 * bounds each need one of those to fire at all. That is also why the seat, not the role,
 * is the predicate: the lean direct proof reviewer is dispatched as a `developer` so it
 * can write its proof checks, and is bounded here on its caller's word alone (#2969).
 *
 * The end is NOT a kill cause. `killCause` is the failure-or-cap vocabulary
 * `describeOutcome`, the step router, the cap-kill recorders, `killDetail` and the
 * completion event all read, and each treats a member as something that went
 * wrong — which is why the post-verdict stop rides `reviewStopReason` instead
 * (`spawn-review-bounds.ts`). A reviewer ended here may well have already written
 * findings and the result keeps them, so the outcome rides its own field,
 * `boundedPartial` (types.ts), which no failure path reads.
 *
 * Bounded reviewer seats only (`isRepeatBoundedSeat`), and ON by default: every
 * wanderer in the corpus is a reviewer (a lens held one line for hundreds of turns;
 * a lean proof reviewer ran 380 turns and 59M cached tokens with zero findings), while
 * a developer child is expected to run one long command between two different
 * sentences. That is why the proof seat is named by the caller rather than folded into
 * the role list: it is a reviewer that must be spawned as a developer so it can write
 * its checks (#2969). Both windows are read at construction, like `capKillGraceMs()` is
 * read once per spawn: a detector whose threshold moved mid-stream could end a child on
 * a window it was never given.
 */

import type { SteerSource } from "./dispatch-steer.ts";
import type { PiJsonEvent } from "./pi-event-shapes.ts";
import { isBoundedReviewerSeat } from "./review-bounds.ts";
import { traceWarn } from "./trace.ts";

/** The steer's source tag, distinct from every bound's so the operator's
 *  scrollback says which bound is nudging (the next one is the end). */
export const REPEAT_STEER_SOURCE: SteerSource = "driver-review-repeat";

/** The bound name carried on `DispatchResult.boundedPartial` (types.ts) when
 *  this detector ended the child. */
export const REPEAT_BOUND_NAME = "repeat" as const;

/** The two windows' shipped default, in unchanged turns of one assistant
 *  message. The field shapes run hundreds; a reviewer that is working re-says a
 *  line a handful of times, and 60 separates the two with room to spare. */
export const DEFAULT_REPEAT_TURNS = 60;

/** The master switch every other reviewer bound honours: with the caps off
 *  nothing of ours ends a child. Read per detector, like `loopDetectorEnabled()`. */
function capsOn(): boolean {
  return process.env.PI_ENSEMBLE_DISPATCH_CAPS !== "0";
}

/**
 * One window knob, in turns. Unset or blank is the default (never `Number("")`
 * === 0, which would end every reviewer on its first repeated turn); a
 * non-positive or non-integer value is warned about and reads as the default —
 * the same rule `reviewSkillReadCap` applies to its own knob.
 */
export function repeatWindowTurns(key: string): number {
  const raw = process.env[key]?.trim() ?? "";
  if (raw === "") return DEFAULT_REPEAT_TURNS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    traceWarn(
      `${key}="${raw}" is not a positive integer of turns — using ${String(DEFAULT_REPEAT_TURNS)}`,
    );
    return DEFAULT_REPEAT_TURNS;
  }
  return n;
}

/** Unchanged turns before the report-demanding steer (first window). */
export function repeatSteerTurns(): number {
  return repeatWindowTurns("PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS");
}

/** Further unchanged turns, on top of the first window, before the end (second
 *  window). */
export function repeatKillTurns(): number {
  return repeatWindowTurns("PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS");
}

/**
 * Does THIS child get the repeat bound? The one seat predicate in
 * `review-bounds.ts` answers it — the reviewer role list, plus the named proof seat
 * a step dispatches under `developer` (#2969). A plain developer child (a lean fixer,
 * a witness) is answered false: it legitimately repeats a status line between long
 * commands, and the field shape this bound catches is a reviewer's.
 */
export function isRepeatBoundedSeat(role: string, seat?: { reviewerSeat?: true }): boolean {
  return isBoundedReviewerSeat(role, seat);
}

/** The exact line the child reads. It demands a report FROM WHAT IT HAS ALREADY
 *  READ — a wanderer told to "wrap up" keeps probing; one told to file what it
 *  has seen files what it has seen. */
export function repeatSteerText(turns: number): string {
  return `You have said the same thing for ${String(turns)} turns while your tools kept running. Stop investigating and report from what you have already read: file every finding you have evidence for now, then end your turn. If you have found nothing, say so in one line and end.`;
}

/** What the bound decided. `steer` is advisory; `kill` is the caller's cue to end
 *  the child and record the partial outcome. */
export type RepeatEvent =
  | { kind: "steer"; turns: number; text: string }
  | { kind: "kill"; turns: number };

export interface RepeatDetector {
  /** Feed one parsed child event. Returns the escalation due from THIS line: at
   *  most one event, and at most one of each kind per child. */
  observe(event: PiJsonEvent): RepeatEvent | null;
  /** Consecutive turns whose last text equalled the previous one (0 until the
   *  first repeat) — the number the steer and the record quote. */
  unchangedTurns(): number;
  /** The message being repeated. */
  lastText(): string | undefined;
  /** True once the end has been handed out (idempotent). */
  killTriggered(): boolean;
  /** True once the steer has been handed out (idempotent). */
  steerTriggered(): boolean;
}

/** The last non-empty text block of an assistant `message_end`, or undefined when
 *  this line is not such a message. Trimmed, so reflowed indentation is still the
 *  same message. */
function lastAssistantText(event: PiJsonEvent): string | undefined {
  const msg = event.message;
  if (event.type !== "message_end" || msg?.role !== "assistant") return undefined;
  // An errored or aborted turn is not a turn of work — the same exclusion
  // `ChildProgress.observeTurn` and the verdict stop make.
  if (msg.stopReason === "error" || msg.stopReason === "aborted") return undefined;
  let last: string | undefined;
  for (const block of msg.content ?? []) {
    if (block.type === "text" && block.text?.trim()) last = block.text.trim();
  }
  return last;
}

/**
 * The per-spawn detector. One instance per reviewer spawn, fed from the stdout
 * line handler (the only site that sees every parsed event exactly once, as the
 * skill re-read guard's jsdoc puts it). It decides nothing but what it observed:
 * the caller (`spawn-repeat-bound.ts`) holds the stdin, the steer seam and the
 * kill, and it is the caller that records the outcome.
 */
export function createRepeatDetector(
  windows: { steer: number; kill: number } = {
    steer: repeatSteerTurns(),
    kill: repeatKillTurns(),
  },
): RepeatDetector {
  const active = capsOn();
  let last: string | undefined;
  let unchanged = 0;
  let steered = false;
  let killed = false;
  return {
    observe: (event) => {
      if (!active || event.type !== "message_end") return null;
      const text = lastAssistantText(event);
      // A turn with no text (tool calls only) neither repeats nor resets: it
      // says nothing about the message the child is holding.
      if (text === undefined) return null;
      if (text === last) unchanged += 1;
      else {
        last = text;
        unchanged = 0;
      }
      if (!steered && unchanged >= windows.steer) {
        steered = true;
        return { kind: "steer", turns: unchanged, text: repeatSteerText(unchanged) };
      }
      // The end lands `windows.kill` turns AFTER the steer fired — the criterion's
      // "a further configurable number of turns", so one counter says both.
      if (steered && !killed && unchanged >= windows.steer + windows.kill) {
        killed = true;
        return { kind: "kill", turns: unchanged };
      }
      return null;
    },
    unchangedTurns: () => unchanged,
    lastText: () => last,
    killTriggered: () => killed,
    steerTriggered: () => steered,
  };
}
