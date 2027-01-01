#!/usr/bin/env bun
/** A child that emits turns without tool calls is a stalled child, not a busy one. */

import type { RunningState } from "../src/progress.ts";
import {
  clearSlowWatchesForTesting,
  feedSlowProgress,
  watchSlowDispatch,
} from "../src/slow-notice.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

function state(turns: number, toolUses = 0): RunningState {
  return {
    role: "explore",
    turns,
    toolUses,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns },
    totalTokens: 0,
    elapsedMs: 0,
    done: false,
  };
}

const previous = process.env.PI_ENSEMBLE_SLOW_NOTICE_IDLE_TURNS;
process.env.PI_ENSEMBLE_SLOW_NOTICE_IDLE_TURNS = "3";
process.env.PI_ENSEMBLE_SLOW_NOTICE_TURNS = "1000";
process.env.PI_ENSEMBLE_SLOW_NOTICE_MS = "1000000";
process.env.PI_ENSEMBLE_SLOW_NOTICE_TOKENS = "1000000000";
clearSlowWatchesForTesting();
const notices: string[] = [];
const steers: string[] = [];
const watch = watchSlowDispatch({
  id: "issue-1961-stall",
  role: "explore",
  label: "explore",
  pi: { sendUserMessage: (text) => notices.push(text) },
  steerFn: (_id, text) => steers.push(text),
});
try {
  feedSlowProgress("issue-1961-stall", state(0));
  feedSlowProgress("issue-1961-stall", state(1));
  feedSlowProgress("issue-1961-stall", state(2));
  assert(notices.length === 0, "two tool-less turns are below the configured window");
  feedSlowProgress("issue-1961-stall", state(3));
  assert(notices.length === 1, "the third tool-less turn crosses the window");
  assert(notices[0]?.includes("3 turns") === true, "the notice reports turns");
  assert(notices[0]?.includes("0 tool calls") === true, "the notice reports tool calls");
  assert(notices[0]?.includes("no new tool call") === true, "the notice names the stalled dimension");
  assert(steers.length === 1 && steers[0]?.includes("tool calls") === true, "the slow steer carries the tool count");
  feedSlowProgress("issue-1961-stall", state(4, 1));
  assert(notices.length === 1, "a new tool call resets the stall baseline");
} finally {
  watch.stop();
  clearSlowWatchesForTesting();
  if (previous === undefined) delete process.env.PI_ENSEMBLE_SLOW_NOTICE_IDLE_TURNS;
  else process.env.PI_ENSEMBLE_SLOW_NOTICE_IDLE_TURNS = previous;
  delete process.env.PI_ENSEMBLE_SLOW_NOTICE_TURNS;
  delete process.env.PI_ENSEMBLE_SLOW_NOTICE_MS;
  delete process.env.PI_ENSEMBLE_SLOW_NOTICE_TOKENS;
}

console.log(`\nexit ${exit}`);
process.exit(exit);
