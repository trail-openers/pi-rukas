/** No-tool progress dimension for the slow-run watch. */
import type { RunningState } from "./progress.ts";

export const DEFAULT_NO_TOOL_TURNS = 30;

export interface NoToolProgress {
  lastTurns: number;
  lastToolUses: number;
  turnsWithoutTool: number;
  baseThreshold: number;
  nextThreshold: number;
}

export function noToolWindowFromEnv(): number {
  if (process.env.PI_ENSEMBLE_SLOW_NOTICE === "0") return Number.POSITIVE_INFINITY;
  const raw = process.env.PI_ENSEMBLE_SLOW_NOTICE_NO_TOOL_TURNS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_NO_TOOL_TURNS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_NO_TOOL_TURNS;
  return value === 0 ? Number.POSITIVE_INFINITY : value;
}

export function toolCallCount(state: RunningState): number {
  return Math.max(state.toolUses ?? 0, state.usage?.toolCalls ?? 0);
}

export function createNoToolProgress(window: number): NoToolProgress {
  return {
    lastTurns: 0,
    lastToolUses: 0,
    turnsWithoutTool: 0,
    baseThreshold: window,
    nextThreshold: window,
  };
}

/** Advance the window by assistant turns, resetting only on a new tool call. */
export function observeNoToolProgress(progress: NoToolProgress, state: RunningState): boolean {
  const turns = Math.max(0, state.turns);
  const toolUses = toolCallCount(state);
  const delta = Math.max(0, turns - progress.lastTurns);
  if (toolUses > progress.lastToolUses) {
    progress.turnsWithoutTool = 0;
    progress.nextThreshold = progress.baseThreshold;
  } else progress.turnsWithoutTool += delta;
  progress.lastTurns = turns;
  progress.lastToolUses = Math.max(progress.lastToolUses, toolUses);
  if (progress.turnsWithoutTool < progress.nextThreshold) return false;
  progress.nextThreshold *= 2;
  return true;
}
