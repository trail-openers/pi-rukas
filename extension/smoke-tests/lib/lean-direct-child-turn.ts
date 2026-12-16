/**
 * lib/lean-direct-child-turn — what one dispatch's worth of a fake seat's work looks like to the on-arm
 * driver (`lean-direct-on-arm.ts`), kept apart so the driver stays under the file-size gate.
 */
import type { ChildWrites } from "./lean-direct-rows.ts";
import { childResult, collapsedReply } from "./lean-direct-forge.ts";
import type { DispatchResult } from "../../src/dispatch.ts";

/** One dispatch's worth of the child's work, applied when the step asks for its child. */
export interface ChildTurn {
  /** Files this turn leaves in the tree, untracked and unstaged, as a real seat does. */
  writes?: ChildWrites;
  /** Files this turn COMMITTED itself — the state a real seat can also hand the fold, and the one
   *  the fold's reset must undo. */
  committed?: ChildWrites;
  /** The child answered without writing anything; a kind is a real reply (`collapsedReply`). */
  emptyAnswer?: boolean | "thinking" | "text";
  /** The child's final turn's stop reason (`"length"`: cut at its output cap). The reply is silent;
   *  a seat that reported what it did and was cut anyway says so with `reportedWorkWithStop` — the
   *  shape a child cut at its bound leaves to the step: a reply that reads like work, no fold run. */
  stopReason?: string;
  /** The reply carries text and tool uses WITH the stop reason — what a real child cut at its cap
   *  after saying what it did looks like to the step. */
  reportedWorkWithStop?: boolean;
  /** Git commands the child runs in the tree after its writes (amend, reset, detach). */
  git?: string[][];
  /** The child died: `ok:false`, with these fields. */
  dies?: { killCause?: string; errorStop?: string };
}

/** The reply one turn hands the step, after its bytes already sit in the tree. `fired` is the
 *  ceiling a purse row named for this child: a fired child answers with its stop marker. */
export function childReply(
  turn: ChildTurn,
  fired?: { limit: "minutes" | "turns" | "tokens" | "stall"; value: number; used: number },
): DispatchResult {
  if (fired !== undefined)
    return childResult(fired) as unknown as DispatchResult;
  if (turn.stopReason !== undefined)
    return {
      ...(turn.reportedWorkWithStop === true
        ? childResult()
        : { ...childResult(), text: "", toolUses: [], observedToolCalls: 0 }),
      stopReason: turn.stopReason,
    } as unknown as DispatchResult;
  if (typeof turn.emptyAnswer === "string") return collapsedReply(turn.emptyAnswer);
  if (turn.emptyAnswer === true)
    return {
      ...childResult(),
      text: "",
      toolUses: [],
      observedToolCalls: 0,
      // The rig's plain empty answer carries no text and no tool call, which is exactly what
      // `collapseEvents` marks `thinkingOnly` (`spawn-collapse-events.ts`): a reply that made no
      // decision. The step's dead-dispatch arm reads that mark, and `collapsedReply` sets it too —
      // a rig whose empty answer lacked it would let the step accept a no-decision child as an
      // answer and deliver a head the fold never earned.
      thinkingOnly: true,
    } as unknown as DispatchResult;
  if (turn.dies !== undefined)
    return {
      ...childResult(),
      ok: false,
      ...(turn.dies.killCause === undefined ? {} : { killCause: turn.dies.killCause }),
      ...(turn.dies.errorStop === undefined ? {} : { errorStop: turn.dies.errorStop }),
    } as unknown as DispatchResult;
  return childResult();
}
