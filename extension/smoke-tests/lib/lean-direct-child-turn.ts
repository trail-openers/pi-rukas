/**
 * lib/lean-direct-child-turn — what one dispatch's worth of a fake seat's work looks like to the on-arm
 * driver (`lean-direct-on-arm.ts`), kept apart so the driver stays under the file-size gate.
 */
import type { ChildWrites } from "./lean-direct-rows.ts";

/** One dispatch's worth of the child's work, applied when the step asks for its child. */
export interface ChildTurn {
  /** Files this turn leaves in the tree, untracked and unstaged, as a real seat does. */
  writes?: ChildWrites;
  /** Files this turn COMMITTED itself — the state a real seat can also hand the fold, and the one
   *  the fold's reset must undo. */
  committed?: ChildWrites;
  /** The child answered without writing anything; a kind is a real reply (`collapsedReply`). */
  emptyAnswer?: boolean | "thinking" | "text";
  /** The child's final turn's stop reason (`"length"`: cut at its output cap). */
  stopReason?: string;
  /** Git commands the child runs in the tree after its writes (amend, reset, detach). */
  git?: string[][];
  /** The child died: `ok:false`, with these fields. */
  dies?: { killCause?: string; errorStop?: string };
}
