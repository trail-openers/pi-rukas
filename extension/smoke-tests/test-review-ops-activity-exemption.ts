#!/usr/bin/env bun
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { Writable } from "node:stream";
import { emptyRunningState } from "../src/progress.ts";
import { armCapSession, declareKillFlags } from "../src/spawn-watchdog.ts";

const child = new EventEmitter() as ChildProcess;
const stdin = new Writable({
  write(_chunk, _encoding, callback) {
    callback();
  },
});
const kills: string[] = [];
Object.assign(child, {
  stdin,
  exitCode: null,
  signalCode: null,
  kill: (signal: string) => {
    kills.push(signal);
    return true;
  },
});
const runningState = emptyRunningState("ops");
const caps = armCapSession(child, declareKillFlags(), { role: "ops", runningState });
caps.activity?.observeSteer("report now", "pm-tool");
runningState.turns = 1;
caps.observeEvent?.({
  type: "message_end",
  message: { role: "assistant", content: [{ type: "text", text: "writing the report now" }] },
} as never);
caps.activity?.observeSteer("report now", "pm-tool");
runningState.turns = 2;
caps.observeEvent?.({
  type: "message_end",
  message: { role: "assistant", content: [{ type: "text", text: "I'll write the report now" }] },
} as never);
assert.equal(kills.length, 0, "ops children retain the existing exemption from dispatch-cap kills");
caps.cleanup();
