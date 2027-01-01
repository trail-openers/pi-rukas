#!/usr/bin/env bun
/** Caller tool caps and two-promise steer replies retain partial output. */

import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Writable } from "node:stream";
import { childHandles } from "../src/async-jobs-registry.ts";
import { createBudgetProgressSteer } from "../src/budget-progress.ts";
import { steerChild } from "../src/dispatch-steer.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { createActivitySupervision } from "../src/spawn-activity.ts";
import { createToolCallCapSupervisor } from "../src/spawn-tool-call-cap.ts";
import {
  isPromiseOnlyReport,
  isReportDemandingSteer,
} from "../src/tool-call-cap-contract.ts";
import { registerToolCallCapGuard } from "../src/tool-call-cap-guard.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

function fakeChild() {
  const child = new EventEmitter() as ChildProcess & { kills: string[] };
  child.kills = [];
  child.exitCode = null;
  child.signalCode = null;
  child.stdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  child.kill = (signal?: string) => {
    child.kills.push(signal ?? "SIGTERM");
    return true;
  };
  return child;
}

function assistant(text: string, calls = 0, id = text): PiJsonEvent {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        ...(text ? [{ type: "text", text }] : []),
        ...Array.from({ length: calls }, (_, index) => ({
          type: "toolCall",
          id: `${id}-${index}`,
          name: "read",
          arguments: {},
        })),
      ],
    },
  };
}

function result(text = "(no output)"): DispatchResult {
  return {
    role: "explore",
    ok: false,
    text,
    toolUses: [],
    ms: 1,
    exitCode: null,
  };
}

// The cap steers once, then a bounded number of further turns ends the child.
{
  const child = fakeChild();
  const kills: ChildProcess[] = [];
  const steers: string[] = [];
  const cap = createToolCallCapSupervisor({
    cap: 2,
    graceTurns: 2,
    child,
    onSteer: (message) => {
      steers.push(message);
      return true;
    },
    kill: (target) => kills.push(target),
  });
  cap.observe(assistant("partial findings", 1));
  assert(steers.length === 0, "below the cap there is no report steer");
  cap.observe(assistant("partial findings", 1, "second"));
  assert(
    steers.length === 1 && /tool-call cap/i.test(steers[0] ?? ""),
    "the cap tells the child to report",
  );
  assert(kills.length === 0, "the cap turn itself is not the post-cap stop");
  cap.observe(assistant("writing the report now"));
  assert(kills.length === 0, "the first further turn is inside the grace window");
  cap.observe(assistant("writing the report now"));
  assert(kills.length === 1, "the bounded further turn ends the child");
  const out = result();
  cap.apply(out, () => undefined);
  assert(out.killCause === "tool-call-cap", "the cap has a specific cause");
  assert(out.text === "partial findings", "the cap returns substantive partial output");
  const thinkingOnly = result("(thinking content only - no text output)");
  cap.apply(thinkingOnly, () => undefined);
  assert(thinkingOnly.text === "partial findings", "a thinking-only placeholder does not hide partial output");
  cap.observe({
    type: "message_end",
    message: {
      role: "assistant",
      stopReason: "error",
      content: [{ type: "text", text: "provider failure" }],
    },
  });
  const errorOutput = result();
  cap.apply(errorOutput, () => undefined);
  assert(errorOutput.text === "partial findings", "an error stub does not replace substantive partial output");
  cap.stop();
}

// A failed report steer is retried on the next assistant turn.
{
  const child = fakeChild();
  const kills: ChildProcess[] = [];
  let attempts = 0;
  const cap = createToolCallCapSupervisor({
    cap: 1,
    graceTurns: 1,
    child,
    onSteer: () => {
      attempts += 1;
      return attempts > 1;
    },
    kill: (target) => kills.push(target),
  });
  cap.observe(assistant("partial findings", 1));
  assert(attempts === 1, "the cap attempts its report steer");
  cap.observe(assistant("still working"));
  assert(attempts === 2, "an undelivered cap steer is retried on the next turn");
  cap.observe(assistant("writing the report now"));
  assert(kills.length === 1, "the retried cap steer still gets its bounded stop");
  cap.stop();
}

// Assembled agent_end segments carry the same calls as message_end streams.
{
  const child = fakeChild();
  const steers: string[] = [];
  const kills: ChildProcess[] = [];
  const cap = createToolCallCapSupervisor({
    cap: 1,
    graceTurns: 1,
    child,
    onSteer: (message) => {
      steers.push(message);
      return true;
    },
    kill: (target) => kills.push(target),
  });
  cap.observe({
    type: "agent_end",
    willRetry: true,
    messages: [
      {
        role: "assistant",
        content: [
          { type: "text", text: "partial findings" },
          { type: "toolCall", id: "agent-call", name: "read", arguments: {} },
        ],
      },
    ],
  });
  assert(steers.length === 1, "an assembled agent_end counts its tool calls toward the cap");
  cap.observe({
    type: "agent_end",
    willRetry: true,
    messages: [
      { role: "assistant", content: [{ type: "text", text: "writing the report now" }] },
    ],
  });
  assert(kills.length === 1, "assembled-only streams also honor the post-cap turn bound");
  cap.stop();
}

// A final assembled segment still retains its partial output at the cap.
{
  const child = fakeChild();
  const cap = createToolCallCapSupervisor({
    cap: 1,
    child,
    onSteer: () => true,
    kill: () => undefined,
  });
  cap.observe({
    type: "agent_end",
    messages: [
      {
        role: "assistant",
        content: [
          { type: "text", text: "partial findings" },
          { type: "toolCall", id: "final-call", name: "read", arguments: {} },
        ],
      },
    ],
  });
  const out = result();
  cap.apply(out, () => undefined);
  assert(out.text === "partial findings", "a final agent_end at the cap retains partial output");
  cap.stop();
}

// A real report at the grace boundary gets one chance to finish naturally.
{
  const child = fakeChild();
  const kills: ChildProcess[] = [];
  const cap = createToolCallCapSupervisor({
    cap: 1,
    graceTurns: 1,
    child,
    onSteer: () => true,
    kill: (target) => kills.push(target),
  });
  cap.observe(assistant("partial findings", 1));
  cap.observe(assistant("final findings"));
  assert(kills.length === 0, "a substantive report at the grace boundary is not killed");
  cap.observe(assistant("more findings"));
  assert(kills.length === 1, "a later non-report turn cannot bypass the cap");
  cap.stop();
}

assert(isPromiseOnlyReport("writing the report now"), "the incident wording is promise-only");
assert(
  isPromiseOnlyReport("I’m going to write the report now"),
  "curly contracted promises are recognized",
);
assert(isPromiseOnlyReport("I will be writing the report now:"), "will-be phrasing is recognized");
assert(
  !isPromiseOnlyReport("Report the findings"),
  "a bare report imperative is not treated as a promise",
);
assert(
  !isPromiseOnlyReport("write the report now"),
  "a bare write imperative is not treated as a promise",
);
assert(!isReportDemandingSteer("Budget: turn 1 of 2."), "a pacing-only steer is not a report demand");
assert(
  isReportDemandingSteer("Report your findings now, then end your turn."),
  "a close-out steer is a report demand",
);
assert(!isPromiseOnlyReport("I will prepare the findings"), "follow-up work is not promise-only");
assert(
  !isPromiseOnlyReport("I'll write the report now, then continue"),
  "a promise plus work is substantive",
);
assert(
  !isPromiseOnlyReport("I found the writer and will report the diff."),
  "findings are substantive",
);

// The child-side guard enforces the same ceiling even when the parent cannot
// observe a nested call directly.
{
  const keys = [
    "PI_ENSEMBLE_CHILD_TOOL_CALL_CAP",
    "PI_ENSEMBLE_TOOL_CALL_CAP",
    "PI_ENSEMBLE_DISPATCH_CAPS",
    "PI_ENSEMBLE_ROLE",
  ] as const;
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  const handlers: Array<(event: unknown, context: unknown) => unknown> = [];
  const pi = {
    on(event: string, handler: (event: unknown, context: unknown) => unknown) {
      if (event === "tool_call") handlers.push(handler);
    },
  } as unknown as ExtensionAPI;
  try {
    process.env.PI_ENSEMBLE_CHILD_TOOL_CALL_CAP = "2";
    process.env.PI_ENSEMBLE_DISPATCH_CAPS = "1";
    process.env.PI_ENSEMBLE_ROLE = "explore";
    registerToolCallCapGuard(pi);
    const results = [
      await handlers[0]?.({ toolName: "read", input: {} }, {}),
      await handlers[0]?.({ toolName: "read", input: {} }, {}),
      await handlers[0]?.({ toolName: "read", input: {} }, {}),
    ];
    assert(handlers.length === 1, "the cap guard registers one tool_call hook");
    assert(
      results[0] === undefined && results[1] === undefined,
      "the guard allows calls up to the cap",
    );
    assert(
      (results[2] as { block?: boolean } | undefined)?.block === true,
      "the guard refuses the call past the cap",
    );
    const opsHandlers: typeof handlers = [];
    const opsPi = {
      on(event: string, handler: (event: unknown, context: unknown) => unknown) {
        if (event === "tool_call") opsHandlers.push(handler);
      },
    } as unknown as ExtensionAPI;
    process.env.PI_ENSEMBLE_ROLE = "ops";
    registerToolCallCapGuard(opsPi);
    assert(opsHandlers.length === 0, "the ops exemption matches the parent cap supervisor");
  } finally {
    for (const key of keys) {
      const value = saved.get(key);
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
  }
}

// Two actual steer answers, not two steers sent before either answer.
{
  const child = fakeChild();
  const kills: string[] = [];
  let turns = 0;
  const activity = createActivitySupervision({
    child,
    stdin: child.stdin,
    state: () => ({ turns, toolCalls: 0 }),
    armBound: () => undefined,
    exited: () => false,
    kill: () => kills.push("stop"),
  });
  const key = "issue-1961-promise";
  childHandles.set(key, {
    stdin: child.stdin,
    label: "explore",
    role: "explore",
  });
  try {
    activity.observeEvent(assistant("partial findings"));
    assert(steerChild(key, "report now", "pm-tool").delivered, "first steer is delivered");
    activity.observeEvent(assistant("writing the report now"));
    assert(kills.length === 0, "one promise-only answer is not enough");
    assert(steerChild(key, "report now again", "pm-tool").delivered, "second steer is delivered");
    activity.observeEvent(assistant("I'll write the report now"));
    assert(kills.length === 1, "two promise-only answers end the child");
    const out = result();
    activity.apply(out, () => undefined);
    assert(out.text === "partial findings", "the forced stop retains earlier findings");
    assert(
      out.endedAsDone === undefined && out.ok === false,
      "the forced stop is an incomplete partial result",
    );
  } finally {
    activity.stop();
    childHandles.delete(key);
  }
}

// Raw stdin steers from the no-seam lens path participate in the same watch.
{
  const child = fakeChild();
  const kills: string[] = [];
  let turns = 0;
  const activity = createActivitySupervision({
    child,
    stdin: child.stdin,
    state: () => ({ turns, toolCalls: 0 }),
    armBound: () => undefined,
    exited: () => false,
    kill: () => kills.push("stop"),
  });
  const firstProgress = createBudgetProgressSteer({
    role: "explore",
    commits: false,
    turns: 1,
    stdin: child.stdin,
  });
  const secondProgress = createBudgetProgressSteer({
    role: "explore",
    commits: false,
    turns: 1,
    stdin: child.stdin,
  });
  try {
    activity.observeEvent(assistant("partial findings"));
    firstProgress.onAssistantTurn(1);
    activity.observeEvent(assistant("writing the report now"));
    secondProgress.onAssistantTurn(1);
    activity.observeEvent(assistant("I'll write the report now"));
    assert(kills.length === 1, "two promise-only replies to raw stdin steers end the child");
    const out = result();
    activity.apply(out, () => undefined);
    assert(out.text === "partial findings", "the raw-steer stop retains partial output");
  } finally {
    firstProgress.stop();
    secondProgress.stop();
    activity.stop();
  }
}

// Pacing-only steers do not manufacture a promise-only streak.
{
  const child = fakeChild();
  const kills: string[] = [];
  const activity = createActivitySupervision({
    child,
    stdin: child.stdin,
    state: () => ({ turns: 0, toolCalls: 0 }),
    armBound: () => undefined,
    exited: () => false,
    kill: () => kills.push("stop"),
  });
  try {
    activity.observeEvent(assistant("partial findings"));
    activity.observeSteer("Budget: turn 1 of 2.", "driver-budget-progress");
    activity.observeEvent(assistant("writing the report now"));
    activity.observeSteer("Budget: turn 2 of 2.", "driver-budget-progress");
    activity.observeEvent(assistant("writing the report now"));
    assert(kills.length === 0, "two pacing-only steers do not end the child");
  } finally {
    activity.stop();
  }
}

// A malformed event cannot take down the spawn's only event stream.
{
  const child = fakeChild();
  const activity = createActivitySupervision({
    child,
    stdin: child.stdin,
    state: () => ({ turns: 0, toolCalls: 0 }),
    cap: 1,
    armBound: () => undefined,
    exited: () => false,
    kill: () => undefined,
  });
  try {
    let threw = false;
    try {
      activity.observeEvent({
        type: "message_end",
        message: { role: "assistant", content: [null] },
      } as unknown as PiJsonEvent);
    } catch {
      threw = true;
    }
    assert(!threw, "a malformed activity event is contained");
    activity.observeEvent(assistant("partial findings", 1));
    const out = result();
    activity.apply(out, () => undefined);
    assert(out.text === "partial findings", "the event stream continues after a malformed event");
  } finally {
    activity.stop();
  }
}

// A second steer before an answer cannot manufacture two promise replies.
{
  const child = fakeChild();
  const kills: string[] = [];
  const activity = createActivitySupervision({
    child,
    stdin: child.stdin,
    state: () => ({ turns: 0, toolCalls: 0 }),
    armBound: () => undefined,
    exited: () => false,
    kill: () => kills.push("stop"),
  });
  try {
    activity.observeSteer("report now", "pm-tool");
    activity.observeSteer("report again", "pm-tool");
    activity.observeEvent(assistant("writing the report now"));
    activity.observeEvent(assistant("writing the report now"));
    assert(kills.length === 0, "unanswered steers do not count as two replies");
  } finally {
    activity.stop();
  }
}

console.log(`\nexit ${exit}`);
process.exit(exit);
