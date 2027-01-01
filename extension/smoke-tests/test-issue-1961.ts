#!/usr/bin/env bun
/** Regression coverage for turns without tool progress and caller bounds. */

import { LogicalToolCallCounter } from "../src/logical-tool-calls.ts";
import { emptyRunningState, ingestEvent } from "../src/progress.ts";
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

const saved = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined): void {
  if (!saved.has(key)) saved.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
function restoreEnv(): void {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

for (const key of [
  "PI_ENSEMBLE_SLOW_NOTICE",
  "PI_ENSEMBLE_SLOW_NOTICE_MS",
  "PI_ENSEMBLE_SLOW_NOTICE_TURNS",
  "PI_ENSEMBLE_SLOW_NOTICE_TOKENS",
  "PI_ENSEMBLE_SLOW_NOTICE_NO_TOOL_TURNS",
  "PI_ENSEMBLE_AUTO_STEER",
])
  setEnv(key, undefined);
setEnv("PI_ENSEMBLE_SLOW_NOTICE_MS", "1000000");
setEnv("PI_ENSEMBLE_SLOW_NOTICE_TURNS", "1000");
setEnv("PI_ENSEMBLE_SLOW_NOTICE_TOKENS", "1000000000");
setEnv("PI_ENSEMBLE_SLOW_NOTICE_NO_TOOL_TURNS", "3");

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
const watch = watchSlowDispatch({
  id: "issue-1961-idle",
  role: "explore",
  label: "explore",
  pi: { sendUserMessage: (text) => notices.push(text) },
  steerFn: () => ({ delivered: true }),
});
feedSlowProgress("issue-1961-idle", state(1, 0));
feedSlowProgress("issue-1961-idle", state(2, 0));
assert(notices.length === 0, "two tool-free turns stay below the configured window");
feedSlowProgress("issue-1961-idle", state(3, 0));
assert(notices.length === 1, "the third tool-free turn fires the slow watch");
assert(notices[0]?.includes("3 turns") === true, "the notice includes turns");
assert(notices[0]?.includes("0 tool calls") === true, "the notice includes tool calls");
watch.stop();

const resetNotices: string[] = [];
const resetWatch = watchSlowDispatch({
  id: "issue-1961-idle-reset",
  role: "explore",
  label: "explore",
  noToolTurns: 2,
  pi: { sendUserMessage: (text) => resetNotices.push(text) },
  steerFn: () => ({ delivered: true }),
});
feedSlowProgress("issue-1961-idle-reset", state(1, 1));
feedSlowProgress("issue-1961-idle-reset", state(2, 1));
feedSlowProgress("issue-1961-idle-reset", state(3, 2));
feedSlowProgress("issue-1961-idle-reset", state(4, 2));
assert(resetNotices.length === 0, "a new tool call restarts the no-tool window");
feedSlowProgress("issue-1961-idle-reset", state(5, 2));
assert(resetNotices.length === 1, "the reset window fires after two further tool-free turns");
assert(resetNotices[0]?.includes("2 tool calls") === true, "the reset notice includes the new tool count");
resetWatch.stop();

const running = emptyRunningState("explore");
const call = {
  type: "message_end",
  message: {
    role: "assistant",
    content: [{ type: "toolCall", id: "retry-call", name: "read", arguments: {} }],
  },
} as const;
ingestEvent(running, call, 0);
ingestEvent(running, call, 0);
assert(running.toolUses === 1, "a replayed tool call is counted once");

const anonymous = emptyRunningState("explore");
const anonymousCall = () =>
  ({
    type: "message_end",
    message: {
      role: "assistant",
      content: [{ type: "toolCall", name: "read", arguments: { path: "x" } }],
    },
  }) as const;
ingestEvent(anonymous, anonymousCall(), 0);
ingestEvent(anonymous, anonymousCall(), 0);
assert(anonymous.toolUses === 2, "separate id-less calls are each counted");

const assembled = new LogicalToolCallCounter();
const assembledMessage = {
  role: "assistant",
  content: [{ type: "toolCall", name: "read", arguments: { path: "x" } }],
} as const;
assembled.observeMessage(assembledMessage);
assembled.observeAgentEnd([assembledMessage]);
assert(assembled.count === 1, "an assembled replay does not double-count an id-less call");
assembled.observeMessage(assembledMessage);
assert(assembled.count === 2, "a later id-less call still counts after an assembled replay");

restoreEnv();
console.log(`\nexit ${exit}`);
process.exit(exit);
