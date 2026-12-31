#!/usr/bin/env bun
/** AC3/AC4: a caller's tool cap steers once, then ends a non-reporting child. */
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { emptyRunningState } from "../src/progress.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import {
  createToolCallCapSupervisor,
  toolCallCapText,
} from "../src/spawn-tool-call-cap.ts";
import type { DispatchResult } from "../src/types.ts";
import { budgetArms, parseMaxToolCalls } from "../src/dispatch-budget-params.ts";
import { registerToolCallCapGuard } from "../src/tool-call-cap-guard.ts";
import { TOOL_CALL_CAP_ENV } from "../src/tool-call-cap-contract.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const child = new EventEmitter() as ChildProcess & { kills: string[] };
child.kills = [];
child.kill = (signal?: string) => {
  child.kills.push(signal ?? "SIGTERM");
  return true;
};
const steers: string[] = [];
const supervisor = createToolCallCapSupervisor({
  cap: 2,
  graceTurns: 2,
  child,
  onSteer: (message) => {
    steers.push(message);
  },
});
const state = emptyRunningState("explore");
const assistant = (text: string, calls = 0): PiJsonEvent => ({
  type: "message_end",
  message: {
    role: "assistant",
    content: [
      ...(text ? [{ type: "text", text }] : []),
      ...Array.from({ length: calls }, (_, i) => ({
        type: "toolCall",
        id: `call-${i}`,
        name: "read",
        arguments: {},
      })),
    ],
  },
});
state.turns = 1;
state.toolUses = 2;
state.usage.toolCalls = 2;
supervisor.observe(assistant("partial findings", 2), state);
assert(steers.length === 1 && steers[0] === toolCallCapText(2), "the cap sends one report steer");
assert(child.kills.length === 0, "the cap turn itself is not the post-cap stop");
state.turns = 2;
supervisor.observe(assistant("writing the report now"), state);
assert(child.kills.length === 0, "one post-cap turn is still inside the grace allowance");
state.turns = 3;
supervisor.observe(assistant("writing the report now"), state);
assert(child.kills.length > 0, "the bounded post-cap turn ends the child");
const result: DispatchResult = {
  role: "explore",
  ok: false,
  text: "writing the report now",
  toolUses: [],
  ms: 1,
  exitCode: 143,
};
supervisor.apply(result, () => undefined);
assert(result.killCause === "tool-call-cap", "the cap gets a distinct kill cause");
assert(result.text === "partial findings", "a promise-only fallback does not erase partial output");
supervisor.observe({ type: "agent_end", messages: [] }, state);

// Repeated substantive turns get only the single grace-boundary pass.
{
  const repeatedChild = new EventEmitter() as ChildProcess & { kills: string[] };
  repeatedChild.kills = [];
  repeatedChild.kill = (signal?: string) => {
    repeatedChild.kills.push(signal ?? "SIGTERM");
    return true;
  };
  const repeated = createToolCallCapSupervisor({
    cap: 1,
    graceTurns: 1,
    child: repeatedChild,
    onSteer: () => true,
  });
  const repeatedState = emptyRunningState("explore");
  repeatedState.turns = 1;
  repeatedState.toolUses = 1;
  repeatedState.usage.toolCalls = 1;
  repeated.observe(assistant("partial findings", 1), repeatedState);
  repeatedState.turns = 2;
  repeated.observe(assistant("final findings"), repeatedState);
  assert(repeatedChild.kills.length === 0, "the grace-boundary report gets its one pass");
  repeatedState.turns = 3;
  repeated.observe(assistant("more findings"), repeatedState);
  assert(repeatedChild.kills.length === 1, "a later substantive turn cannot bypass the cap kill");
  repeatedState.turns = 4;
  repeated.observe(assistant("still working"), repeatedState);
  assert(repeatedChild.kills.length === 1, "the cap kill remains latched");
}

// An aborted final message still carries the only substantive partial report.
{
  const abortedChild = new EventEmitter() as ChildProcess & { kills: string[] };
  abortedChild.kills = [];
  abortedChild.kill = () => true;
  const aborted = createToolCallCapSupervisor({
    cap: 1,
    graceTurns: 10,
    child: abortedChild,
    onSteer: () => true,
  });
  const abortedState = emptyRunningState("explore");
  abortedState.turns = 1;
  abortedState.toolUses = 1;
  abortedState.usage.toolCalls = 1;
  aborted.observe(assistant("", 1), abortedState);
  abortedState.turns = 2;
  aborted.observe(
    {
      type: "message_end",
      message: {
        role: "assistant",
        stopReason: "aborted",
        content: [{ type: "text", text: "aborted findings" }],
      },
    },
    abortedState,
  );
  const abortedResult: DispatchResult = {
    role: "explore",
    ok: false,
    text: "writing the report now",
    toolUses: [],
    ms: 1,
    exitCode: 143,
  };
  aborted.apply(abortedResult, () => undefined);
  assert(abortedResult.text === "aborted findings", "an aborted message preserves partial output");
}

// A failed registry delivery must not skip the report instruction entirely.
const fallbackSteers: string[] = [];
const fallbackState = emptyRunningState("explore");
const fallback = createToolCallCapSupervisor({
  cap: 1,
  graceTurns: 10,
  child,
  onSteer: () => false,
  writeSteer: (message) => fallbackSteers.push(message),
});
fallbackState.turns = 1;
fallbackState.toolUses = 1;
fallbackState.usage.toolCalls = 1;
fallback.observe(assistant("partial", 1), fallbackState);
assert(fallbackSteers.length === 1, "a failed steer delivery falls back to the child stdin");

assert(budgetArms({ maxToolCalls: 2 }).toolCallCap === 2, "maxToolCalls becomes the spawn cap");
assert(parseMaxToolCalls(undefined) === undefined, "an absent cap stays unbounded");
let invalidRefused = false;
try {
  parseMaxToolCalls(0);
} catch {
  invalidRefused = true;
}
assert(invalidRefused, "a zero cap is refused at the dispatch boundary");

const previousCap = process.env[TOOL_CALL_CAP_ENV];
process.env[TOOL_CALL_CAP_ENV] = "1";
const handlers: Array<(event: unknown, ctx: unknown) => unknown> = [];
const fakePi = {
  on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
    if (event === "tool_call") handlers.push(handler);
  },
} as never;
registerToolCallCapGuard(fakePi);
const call = { toolName: "read", input: {} };
assert((await handlers[0]?.(call, {})) === undefined, "the call at the cap is allowed");
const refused = (await handlers[0]?.(call, {})) as { block?: boolean; reason?: string };
assert(refused?.block === true && refused.reason?.includes("report") === true, "the next call is refused with a report instruction");
if (previousCap === undefined) delete process.env[TOOL_CALL_CAP_ENV];
else process.env[TOOL_CALL_CAP_ENV] = previousCap;
console.log(`\nexit ${exit}`);
process.exit(exit);
