#!/usr/bin/env bun
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import { childHandles } from "../src/async-jobs-registry.ts";
import { steerChild } from "../src/dispatch-steer.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { createCapSession } from "../src/spawn-caps.ts";

function fakeChild(): ChildProcess & { kills: number } {
  const child = new EventEmitter() as ChildProcess & { kills: number };
  child.kills = 0;
  child.exitCode = null;
  child.signalCode = null;
  child.stdin = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  child.kill = () => { child.kills += 1; return true; };
  return child;
}

function assistant(text: string) {
  return { role: "assistant", content: [{ type: "text", text }] } as const;
}

function reply(text: string): PiJsonEvent {
  return { type: "message_end", message: assistant(text) };
}

function retry(text: string): PiJsonEvent {
  return { type: "agent_end", willRetry: true, messages: [assistant(text)] };
}

const child = fakeChild();
const key = "review-1961-retry";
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
});
childHandles.set(key, { stdin: child.stdin, label: "explore", role: "explore" });
try {
  caps.observeEvent?.(reply("partial findings"));
  assert.equal(steerChild(key, "report now", "pm-tool").delivered, true);
  caps.observeEvent?.(reply("writing the report now"));
  caps.observeEvent?.(retry("writing the report now"));
  assert.equal(steerChild(key, "report again", "pm-tool").delivered, true);
  caps.observeEvent?.(reply("writing the report now"));
  caps.observeEvent?.(retry("writing the report now"));
  assert.equal(child.kills, 0, "retrying agent_end segments are not completed steer answers");
} finally {
  caps.cleanup();
  childHandles.delete(key);
}
