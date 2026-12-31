#!/usr/bin/env bun
/** The slow-run watch also catches turns spent without making tool calls. */

import { emptyRunningState, ingestEvent, type RunningState } from "../src/progress.ts";
import { SlowIdleTracker, slowNoToolTurnsBase } from "../src/slow-notice-idle.ts";
import {
  clearSlowWatchesForTesting,
  feedSlowProgress,
  watchSlowDispatch,
} from "../src/slow-notice.ts";

let exit = 0;
const assert = (condition: boolean, message: string): void => {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
};

const previous = new Map<string, string | undefined>();
for (const key of [
  "PI_ENSEMBLE_SLOW_NOTICE",
  "PI_ENSEMBLE_SLOW_NOTICE_MS",
  "PI_ENSEMBLE_SLOW_NOTICE_TOKENS",
  "PI_ENSEMBLE_SLOW_NOTICE_TURNS",
  "PI_ENSEMBLE_SLOW_NOTICE_NO_TOOL_TURNS",
  "PI_ENSEMBLE_AUTO_STEER",
]) {
  previous.set(key, process.env[key]);
  delete process.env[key];
}
assert(slowNoToolTurnsBase() === 30, "the default idle window is 30 turns");
process.env.PI_ENSEMBLE_SLOW_NOTICE_NO_TOOL_TURNS = "3";
process.env.PI_ENSEMBLE_SLOW_NOTICE_TURNS = "1000";
process.env.PI_ENSEMBLE_SLOW_NOTICE_MS = "1000000";
process.env.PI_ENSEMBLE_SLOW_NOTICE_TOKENS = "1000000000";

const state = (turns: number, toolUses: number): RunningState => ({
  role: "explore",
  turns,
  toolUses,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns },
  totalTokens: 0,
  elapsedMs: 0,
  done: false,
});

clearSlowWatchesForTesting();
const notices: string[] = [];
const steers: string[] = [];
const slowEvents: Array<{ toolCalls?: number }> = [];
const watch = watchSlowDispatch({
  id: "idle-child",
  role: "explore",
  label: "explore",
  pi: { sendUserMessage: (text) => notices.push(text) },
  steerFn: (_id, text) => {
    steers.push(text);
    return { delivered: true };
  },
  onSlow: (info) => slowEvents.push(info),
});

feedSlowProgress("idle-child", state(1, 0));
feedSlowProgress("idle-child", state(2, 0));
assert(notices.length === 0, "fewer than three turns without a tool call does not fire");
feedSlowProgress("idle-child", state(3, 0));
assert(notices.length === 1, "three turns without a new tool call fires before the turn limit");
assert(notices[0]?.includes("3 turns") === true, "notice reports the turn count");
assert(notices[0]?.includes("0 tool calls") === true, "notice reports the tool-call count");
assert(notices[0]?.includes("no tool calls") === true, "notice names the idle dimension");
assert(slowEvents[0]?.toolCalls === 0, "the durable slow event includes the tool-call count");
assert(steers.length === 1, "the idle crossing gets the automatic steer");
watch.stop();

clearSlowWatchesForTesting();
notices.length = 0;
steers.length = 0;
const resetWatch = watchSlowDispatch({
  id: "idle-reset",
  role: "explore",
  label: "explore",
  pi: { sendUserMessage: (text) => notices.push(text) },
  steerFn: (_id, text) => {
    steers.push(text);
    return { delivered: true };
  },
});
feedSlowProgress("idle-reset", state(1, 0));
feedSlowProgress("idle-reset", state(2, 1));
feedSlowProgress("idle-reset", state(3, 1));
feedSlowProgress("idle-reset", state(4, 1));
assert(notices.length === 0, "a new tool call resets the idle window");
feedSlowProgress("idle-reset", state(5, 1));
assert(notices.length === 1, "the idle window starts again after the new tool call");
resetWatch.stop();

{
  const running = emptyRunningState("explore");
  const tracker = new SlowIdleTracker();
  const call = {
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: "retry-call", name: "read", arguments: {} }],
    },
  } as const;
  ingestEvent(running, call, 0);
  tracker.observe(running);
  ingestEvent(running, call, 0);
  const replay = tracker.observe(running);
  assert(
    replay.toolCalls === 1 && replay.turnsSinceTool === 1,
    "a retried call neither advances the logical count nor resets the idle window",
  );
  ingestEvent(
    running,
    {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "error",
        content: [{ type: "toolCall", id: "error-call", name: "read", arguments: {} }],
      },
    },
    0,
  );
  assert(tracker.observe(running).toolCalls === 1, "an errored message does not count a call");
}

for (const [key, value] of previous) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
console.log(`\nexit ${exit}`);
process.exit(exit);
