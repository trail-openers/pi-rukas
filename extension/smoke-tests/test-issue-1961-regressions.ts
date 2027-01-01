#!/usr/bin/env bun
/** Edge cases for promise-only stops, retries, and advisory steers. */

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import { childHandles } from "../src/async-jobs-registry.ts";
import { createBudgetProgressSteer } from "../src/budget-progress.ts";
import { steerChild } from "../src/dispatch-steer.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { capKillAttribution, createCapSession } from "../src/spawn-caps.ts";
import { slowSteerText } from "../src/slow-notice.ts";
import { turnNudgeText } from "../src/turn-nudge.ts";
import type { DispatchResult } from "../src/types.ts";

function fakeChild(): ChildProcess & { kills: number } {
  const child = new EventEmitter() as ChildProcess & { kills: number };
  child.kills = 0;
  child.pid = 4242;
  child.exitCode = null;
  child.signalCode = null;
  child.stdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  child.kill = () => {
    child.kills += 1;
    return true;
  };
  return child;
}

function session(child: ChildProcess) {
  return createCapSession({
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
}

function reply(text: string): PiJsonEvent {
  return {
    type: "message_end",
    message: { role: "assistant", content: [{ type: "text", text }] },
  };
}

function retryReply(text: string): PiJsonEvent {
  return {
    type: "agent_end",
    willRetry: true,
    messages: [{ role: "assistant", content: [{ type: "text", text }] }],
  };
}

function finalReply(text: string): PiJsonEvent {
  return {
    type: "agent_end",
    willRetry: false,
    messages: [{ role: "assistant", content: [{ type: "text", text }] }],
  };
}

function progressSteers(child: ChildProcess) {
  return [
    createBudgetProgressSteer({ role: "explore", commits: false, turns: 1, stdin: child.stdin }),
    createBudgetProgressSteer({ role: "explore", commits: false, turns: 1, stdin: child.stdin }),
  ];
}

function partialResult(): DispatchResult {
  return { role: "explore", ok: true, text: "(no output)", toolUses: [], ms: 1, exitCode: null };
}

// A forced promise stop retains findings but is not a clean completion.
{
  const child = fakeChild();
  const caps = session(child);
  const steers = progressSteers(child);
  try {
    caps.observeEvent?.(reply("partial findings"));
    steers[0]?.onAssistantTurn(1);
    caps.observeEvent?.(reply("writing the report now"));
    steers[1]?.onAssistantTurn(1);
    caps.observeEvent?.(reply("writing the report now"));
    const result = partialResult();
    capKillAttribution(caps, { role: "explore" }, 0, () => undefined, result);
    assert.equal(child.kills, 1);
    assert.equal(result.endedAsDone, undefined);
    assert.equal(result.ok, false);
    assert.equal(result.text, "partial findings");
  } finally {
    for (const steer of steers) steer.stop();
    caps.cleanup();
  }
}

// A retrying agent_end is not a completed answer and must not kill Pi's retry.
{
  const child = fakeChild();
  const caps = session(child);
  const steers = progressSteers(child);
  try {
    caps.observeEvent?.(retryReply("partial findings"));
    steers[0]?.onAssistantTurn(1);
    caps.observeEvent?.(retryReply("writing the report now"));
    steers[1]?.onAssistantTurn(1);
    caps.observeEvent?.(retryReply("writing the report now"));
    assert.equal(child.kills, 0);
  } finally {
    for (const steer of steers) steer.stop();
    caps.cleanup();
  }
}

// A confirmed first promise survives a retry of the second answer; only the
// confirmed replay ends the child.
{
  const child = fakeChild();
  const caps = session(child);
  const steers = progressSteers(child);
  try {
    caps.observeEvent?.(reply("partial findings"));
    steers[0]?.onAssistantTurn(1);
    caps.observeEvent?.(reply("writing the report now"));
    caps.observeEvent?.(finalReply("writing the report now"));
    steers[1]?.onAssistantTurn(1);
    caps.observeEvent?.(reply("writing the report now"));
    caps.observeEvent?.(retryReply("writing the report now"));
    assert.equal(child.kills, 0);
    caps.observeEvent?.(reply("writing the report now"));
    caps.observeEvent?.(finalReply("writing the report now"));
    assert.equal(child.kills, 1);
  } finally {
    for (const steer of steers) steer.stop();
    caps.cleanup();
  }
}

// Slow-run and turn-nudge advice are not stop signals, even when the reply is
// only a promise to write a report.
{
  const child = fakeChild();
  const caps = session(child);
  const key = "issue-1961-advisory-regression";
  childHandles.set(key, { stdin: child.stdin, label: "explore", role: "explore" });
  try {
    caps.observeEvent?.(reply("partial findings"));
    assert.equal(
      steerChild(key, slowSteerText(0, 30, "explore", 0), "driver-slow-notice").delivered,
      true,
    );
    caps.observeEvent?.(reply("writing the report now"));
    assert.equal(steerChild(key, turnNudgeText(80), "driver-turn-nudge").delivered, true);
    caps.observeEvent?.(reply("writing the report now"));
    assert.equal(child.kills, 0);
  } finally {
    caps.cleanup();
    childHandles.delete(key);
  }
}
