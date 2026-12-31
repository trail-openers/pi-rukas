#!/usr/bin/env bun
/** Regression coverage for the spawn and steer edges of #1961. */
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { childHandles } from "../src/async-jobs-registry.ts";
import { classifyDispatchOutcome } from "../src/adversarial-classify.ts";
import {
  clearSteerResponsesForTesting,
  observeSteerResponse,
  restorePartialReport,
  steerChild,
} from "../src/dispatch-steer.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { emptyRunningState } from "../src/progress.ts";
import { capKillAttribution } from "../src/spawn-caps.ts";
import { retryLadderKillCause } from "../src/work-driver-adversarial-fanout-capkill.ts";
import { declareKillFlags, armCapSession } from "../src/spawn-watchdog.ts";
import type { DispatchResult } from "../src/types.ts";
import { isPromiseOnlyReport } from "../src/tool-call-cap-contract.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

function fakeChild(): ChildProcess & { kills: string[] } {
  const child = new EventEmitter() as ChildProcess & { kills: string[] };
  child.kills = [];
  child.kill = (signal?: string) => {
    child.kills.push(signal ?? "SIGTERM");
    return true;
  };
  child.stdin = { write: () => true } as never;
  return child;
}

function assistant(text: string, calls = 0): PiJsonEvent {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        ...(text ? [{ type: "text", text }] : []),
        ...Array.from({ length: calls }, (_, index) => ({
          type: "toolCall",
          id: `call-${index}`,
          name: "read",
          arguments: {},
        })),
      ],
    },
  };
}

// The new cause survives both adversarial classifiers and the fan-out projection.
{
  const capped: DispatchResult = {
    role: "adversarial-developer",
    ok: false,
    text: "partial findings",
    toolUses: [],
    ms: 1,
    exitCode: 143,
    killCause: "tool-call-cap",
  };
  const classification = classifyDispatchOutcome(capped);
  assert(
    classification.cause === "self-killed:tool-call-cap" &&
      classification.shouldRetry === false &&
      classification.maxRetries === 0,
    "the adversarial classifier parks a tool-call cap without retrying",
  );
  assert(retryLadderKillCause(capped) === "tool-call-cap", "the fan-out preserves the cap cause");
}

// A cap is a killing bound: it must stand down the other advisory supervisors.
{
  const child = fakeChild();
  const flags = declareKillFlags();
  const state = emptyRunningState("explore");
  let armed = false;
  const caps = armCapSession(child, flags, {
    role: "explore",
    runningState: state,
    toolCallCap: 1,
    toolCallCapGraceTurns: 10,
    onSteer: () => true,
    armBound: () => {
      armed = true;
    },
  });
  state.turns = 1;
  state.toolUses = 1;
  state.usage.toolCalls = 1;
  caps.toolCallCap?.observe(assistant("partial", 1), state);
  assert(armed, "the cap supervisor arms the shared killing-bound flag");
  caps.cleanup();
}

// The cap's own kill must not be overwritten by the abort caused by teardown.
{
  const child = fakeChild();
  const flags = declareKillFlags();
  const state = emptyRunningState("explore");
  const caps = armCapSession(child, flags, {
    role: "explore",
    runningState: state,
    toolCallCap: 1,
    toolCallCapGraceTurns: 1,
    onSteer: () => true,
  });
  state.turns = 1;
  state.toolUses = 1;
  state.usage.toolCalls = 1;
  caps.toolCallCap?.observe(assistant("partial", 1), state);
  state.turns = 2;
  caps.toolCallCap?.observe(assistant("writing the report now"), state);
  flags.setAborted(true);
  const result: DispatchResult = {
    role: "explore",
    ok: true,
    text: "writing the report now",
    toolUses: [],
    ms: 1,
    exitCode: 143,
  };
  capKillAttribution(caps, { role: "explore" }, 0, () => undefined, result);
  assert(result.killCause === "tool-call-cap", "the cap kill keeps its own kill cause");
  assert(result.text === "partial", "the cap kill preserves substantive output");
  caps.cleanup();
}

// A substantive answer at the grace boundary is a report, not a reason to kill.
{
  const child = fakeChild();
  const flags = declareKillFlags();
  const state = emptyRunningState("explore");
  const caps = armCapSession(child, flags, {
    role: "explore",
    runningState: state,
    toolCallCap: 1,
    toolCallCapGraceTurns: 1,
    onSteer: () => true,
  });
  state.turns = 1;
  state.toolUses = 1;
  state.usage.toolCalls = 1;
  caps.toolCallCap?.observe(assistant("partial", 1), state);
  state.turns = 2;
  caps.toolCallCap?.observe(assistant("final findings"), state);
  assert(child.kills.length === 0, "a substantive report at the grace boundary is not killed");
  caps.toolCallCap?.observe({ type: "agent_end", messages: [] }, state);
  const result: DispatchResult = {
    role: "explore",
    ok: true,
    text: "final findings",
    toolUses: [],
    ms: 1,
    exitCode: 0,
  };
  capKillAttribution(caps, { role: "explore" }, 0, () => undefined, result);
  assert(result.killCause === undefined && result.text === "final findings", "the reported result stays clean");
  caps.cleanup();
}

// A natural end after a promise-only reply still returns the partial report.
{
  const child = fakeChild();
  const flags = declareKillFlags();
  const state = emptyRunningState("explore");
  const caps = armCapSession(child, flags, {
    role: "explore",
    runningState: state,
    toolCallCap: 1,
    toolCallCapGraceTurns: 2,
    onSteer: () => true,
  });
  state.turns = 1;
  state.toolUses = 1;
  state.usage.toolCalls = 1;
  caps.toolCallCap?.observe(assistant("partial findings", 1), state);
  state.turns = 2;
  caps.toolCallCap?.observe(assistant("writing the report now"), state);
  caps.toolCallCap?.observe({ type: "agent_end", messages: [] }, state);
  const result: DispatchResult = {
    role: "explore",
    ok: true,
    text: "writing the report now",
    toolUses: [],
    ms: 1,
    exitCode: 0,
  };
  capKillAttribution(caps, { role: "explore" }, 0, () => undefined, result);
  assert(result.killCause === undefined, "a natural cap-child exit is not marked as a kill");
  assert(result.text === "partial findings", "a natural cap-child exit retains partial output");
  caps.cleanup();
}

// An agent_end between two promise-only answers must not erase the streak.
{
  clearSteerResponsesForTesting();
  let kills = 0;
  childHandles.set("promise-agent-end", {
    stdin: { write: () => true } as never,
    label: "explore",
    role: "explore",
    kill: () => {
      kills += 1;
    },
  });
  observeSteerResponse("promise-agent-end", assistant("partial findings"));
  assert(steerChild("promise-agent-end", "report now", "pm-tool").delivered, "first steer lands");
  observeSteerResponse("promise-agent-end", assistant("writing the report now"));
  observeSteerResponse("promise-agent-end", { type: "agent_end", messages: [] });
  assert(steerChild("promise-agent-end", "report now", "pm-tool").delivered, "second steer lands");
  observeSteerResponse("promise-agent-end", assistant("I'll write the report now"));
  assert(kills === 1, "two promise-only answers still end the child across agent_end");
  const result = { text: "I'll write the report now" } as DispatchResult;
  restorePartialReport("promise-agent-end", result);
  assert(result.text === "partial findings", "the partial report survives the forced stop");
  childHandles.delete("promise-agent-end");
  clearSteerResponsesForTesting();
}

// Intervening work breaks the consecutive-promise streak.
{
  clearSteerResponsesForTesting();
  let kills = 0;
  childHandles.set("promise-intervening-work", {
    stdin: { write: () => true } as never,
    label: "explore",
    role: "explore",
    kill: () => {
      kills += 1;
    },
  });
  steerChild("promise-intervening-work", "report now", "pm-tool");
  observeSteerResponse("promise-intervening-work", assistant("writing the report now"));
  observeSteerResponse("promise-intervening-work", assistant("new findings"));
  steerChild("promise-intervening-work", "report now", "pm-tool");
  observeSteerResponse("promise-intervening-work", assistant("writing the report now"));
  assert(kills === 0, "substantive work between steers resets the promise streak");
  childHandles.delete("promise-intervening-work");
  clearSteerResponsesForTesting();
}

// An empty agent_end is no answer, so it cannot complete a promise streak.
{
  clearSteerResponsesForTesting();
  let kills = 0;
  childHandles.set("promise-unanswered-steer", {
    stdin: { write: () => true } as never,
    label: "explore",
    role: "explore",
    kill: () => {
      kills += 1;
    },
  });
  steerChild("promise-unanswered-steer", "report now", "pm-tool");
  observeSteerResponse("promise-unanswered-steer", assistant("writing the report now"));
  observeSteerResponse("promise-unanswered-steer", { type: "agent_end", messages: [] });
  steerChild("promise-unanswered-steer", "report now", "pm-tool");
  observeSteerResponse("promise-unanswered-steer", { type: "agent_end", messages: [] });
  steerChild("promise-unanswered-steer", "report now", "pm-tool");
  observeSteerResponse("promise-unanswered-steer", assistant("writing the report now"));
  assert(kills === 0, "an unanswered steer does not count as a promise-only reply");
  childHandles.delete("promise-unanswered-steer");
  clearSteerResponsesForTesting();
}

// Promise-only means the whole answer is a promise, not a promise plus more work.
assert(isPromiseOnlyReport("I'm going to write the report now"), "contracted report promises are recognized");
assert(!isPromiseOnlyReport("I'll write the report now, then continue"), "a promise followed by more work is substantive");
assert(!isPromiseOnlyReport("I'll write the report now and continue"), "a continuation clause is substantive");

// Agent-end-only streams carry the same report and promise signals.
{
  clearSteerResponsesForTesting();
  let kills = 0;
  const agentResponse = (text: string): PiJsonEvent => ({
    type: "agent_end",
    messages: [{ role: "assistant", content: [{ type: "text", text }] }],
  });
  childHandles.set("promise-agent-only", {
    stdin: { write: () => true } as never,
    label: "explore",
    role: "explore",
    kill: () => {
      kills += 1;
    },
  });
  observeSteerResponse("promise-agent-only", agentResponse("partial findings"));
  assert(steerChild("promise-agent-only", "report now", "pm-tool").delivered, "agent-only first steer lands");
  observeSteerResponse("promise-agent-only", agentResponse("writing the report now"));
  assert(steerChild("promise-agent-only", "report now", "pm-tool").delivered, "agent-only second steer lands");
  observeSteerResponse("promise-agent-only", agentResponse("I'll write the report now"));
  assert(kills === 1, "agent-end-only promise answers end the child");
  const result = { text: "I'll write the report now" } as DispatchResult;
  restorePartialReport("promise-agent-only", result);
  assert(result.text === "partial findings", "agent-end-only partial output is retained");
  childHandles.delete("promise-agent-only");
  clearSteerResponsesForTesting();
}

// An aborted final assistant message is still a source of partial findings.
{
  clearSteerResponsesForTesting();
  childHandles.set("aborted-partial", {
    stdin: { write: () => true } as never,
    label: "explore",
    role: "explore",
    kill: () => undefined,
  });
  observeSteerResponse("aborted-partial", assistant(""));
  steerChild("aborted-partial", "report now", "pm-tool");
  observeSteerResponse("aborted-partial", {
    type: "message_end",
    message: {
      role: "assistant",
      stopReason: "aborted",
      content: [{ type: "text", text: "aborted steer findings" }],
    },
  });
  const result = { text: "writing the report now" } as DispatchResult;
  restorePartialReport("aborted-partial", result);
  assert(
    result.text === "aborted steer findings",
    "an aborted steer response preserves partial output",
  );
  childHandles.delete("aborted-partial");
  clearSteerResponsesForTesting();
}

console.log(`\nexit ${exit}`);
process.exit(exit);
