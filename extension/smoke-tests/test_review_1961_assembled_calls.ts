#!/usr/bin/env bun
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import { LogicalToolCallCounter } from "../src/logical-tool-calls.ts";
import type { PiJsonEvent, PiMessage } from "../src/pi-event-shapes.ts";
import { createCapSession } from "../src/spawn-caps.ts";

const child = new EventEmitter() as ChildProcess;
child.exitCode = null;
child.signalCode = null;
child.stdin = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
child.kill = () => true;

function message(path: string): PiMessage {
  return {
    role: "assistant",
    content: [{ type: "toolCall", name: "read", arguments: { path } }],
  };
}

let steers = 0;
const caps = createCapSession({
  role: "explore",
  child,
  totalTokens: () => 0,
  timedOut: () => false,
  inactivityKilled: () => false,
  toolInactivityKilled: () => false,
  noProgressKilled: () => false,
  stalled: () => false,
  aborted: () => false,
  childExited: () => false,
  capKillGraceMs: 0,
  turns: () => 0,
  toolCallCap: 2,
  onSteer: () => { steers += 1; return true; },
});
try {
  caps.observeEvent?.({
    type: "agent_end",
    willRetry: true,
    messages: [message("a"), message("b")],
  } as PiJsonEvent);
  assert.equal(steers, 1, "two distinct id-less calls in an assembled segment reach the cap");
} finally {
  caps.cleanup();
}

const identical = new LogicalToolCallCounter();
identical.observeAgentEnd([message("same"), message("same")]);
assert.equal(identical.count, 2, "identical id-less calls in one assembled segment stay distinct");
