#!/usr/bin/env bun
/** AC1/AC2: turns without tool calls trip the slow watch and are counted. */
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

const previous = { ...process.env };
process.env.PI_ENSEMBLE_SLOW_NOTICE_TURNS = "1000000";
process.env.PI_ENSEMBLE_SLOW_NOTICE_TOKENS = "1000000000";
process.env.PI_ENSEMBLE_SLOW_NOTICE_MS = "1000000000";
process.env.PI_ENSEMBLE_SLOW_NOTICE_NO_TOOL_TURNS = "3";
clearSlowWatchesForTesting();
const notices: string[] = [];
const stop = watchSlowDispatch({
  id: "no-tool",
  role: "explore",
  label: "explore",
  pi: { sendUserMessage: (text) => notices.push(text) },
  steerFn: () => ({ delivered: true }),
});
const state = (turns: number, toolUses: number): RunningState => ({
  role: "explore",
  turns,
  toolUses,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns },
  totalTokens: 0,
  elapsedMs: 0,
  done: false,
});
feedSlowProgress("no-tool", state(1, 0));
feedSlowProgress("no-tool", state(2, 0));
assert(notices.length === 0, "two tool-free turns stay below the three-turn window");
feedSlowProgress("no-tool", state(3, 0));
assert(notices.length === 1, "the third tool-free turn fires the watch");
assert(notices[0]?.includes("3 turns") === true, "notice includes the turn count");
assert(notices[0]?.includes("0 tool calls") === true, "notice includes the tool-call count");
assert(notices[0]?.includes("no tool calls") === true, "notice names the no-tool trigger");
stop.stop();

// A new tool call restarts the window rather than letting an old turn count
// accumulate forever.
clearSlowWatchesForTesting();
notices.length = 0;
const restarted = watchSlowDispatch({
  id: "no-tool-restart",
  role: "explore",
  label: "explore",
  pi: { sendUserMessage: (text) => notices.push(text) },
  steerFn: () => ({ delivered: true }),
});
feedSlowProgress("no-tool-restart", state(1, 0));
feedSlowProgress("no-tool-restart", state(2, 1));
feedSlowProgress("no-tool-restart", state(3, 1));
feedSlowProgress("no-tool-restart", state(4, 1));
assert(notices.length === 0, "a tool call resets the no-tool turn window");
feedSlowProgress("no-tool-restart", state(5, 1));
assert(notices.length === 1, "three turns after the new tool call fire it");
notices.length = 0;
feedSlowProgress("no-tool-restart", state(6, 2));
feedSlowProgress("no-tool-restart", state(7, 2));
feedSlowProgress("no-tool-restart", state(8, 2));
assert(notices.length === 0, "later tool activity restores the configured window");
feedSlowProgress("no-tool-restart", state(9, 2));
assert(notices.length === 1, "the restored window fires after three more turns");
restarted.stop();

for (const key of Object.keys(process.env)) {
  if (!(key in previous)) delete process.env[key];
}
Object.assign(process.env, previous);
console.log(`\nexit ${exit}`);
process.exit(exit);
