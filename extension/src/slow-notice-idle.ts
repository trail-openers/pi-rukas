/** Tool-call progress for the slow-run watch's idle-turn dimension. */

import type { RunningState } from "./progress.ts";

export const DEFAULT_SLOW_NO_TOOL_TURNS = 30;

/** The most complete call count available: execution events also see nested
 * codemode calls, while message blocks cover Pi versions without them. */
export function slowToolCallCount(state: RunningState): number {
  return Math.max(state.toolUses ?? 0, state.usage?.toolCalls ?? 0);
}

export interface SlowIdleObservation {
  toolCalls: number;
  turnsSinceTool: number;
}

/** Remember the last turn that advanced the logical tool-call count. */
export class SlowIdleTracker {
  private toolCalls = 0;
  private toolTurn = 0;

  observe(state: RunningState): SlowIdleObservation {
    const toolCalls = slowToolCallCount(state);
    if (toolCalls !== this.toolCalls) {
      this.toolCalls = toolCalls;
      this.toolTurn = state.turns;
    }
    return {
      toolCalls,
      turnsSinceTool: Math.max(0, state.turns - this.toolTurn),
    };
  }
}

/** Base for the no-new-tool-call window. Zero disables this dimension; an
 * unset or invalid value keeps the calibrated 30-turn default. */
export function slowNoToolTurnsBase(input?: number): number {
  if (process.env.PI_ENSEMBLE_SLOW_NOTICE === "0") return Number.POSITIVE_INFINITY;
  if (input !== undefined) {
    if (input === 0) return Number.POSITIVE_INFINITY;
    return Number.isFinite(input) && input > 0 ? input : DEFAULT_SLOW_NO_TOOL_TURNS;
  }
  const raw =
    process.env.PI_ENSEMBLE_SLOW_NOTICE_NO_TOOL_TURNS ??
    process.env.PI_ENSEMBLE_SLOW_NOTICE_IDLE_TURNS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_SLOW_NO_TOOL_TURNS;
  const value = Number(raw.replace(/_/g, ""));
  if (value === 0) return Number.POSITIVE_INFINITY;
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_SLOW_NO_TOOL_TURNS;
}
