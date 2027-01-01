#!/usr/bin/env bun
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { createCapSession } from "../src/spawn-caps.ts";

const child = new EventEmitter() as ChildProcess & { kills: number };
child.kills = 0;
child.exitCode = null;
child.signalCode = null;
child.stdin = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
child.kill = () => { child.kills += 1; return true; };

function reply(text: string, calls = 0): PiJsonEvent {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "text", text },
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
  toolCallCap: 1,
  toolCallCapGraceTurns: 1,
  onSteer: (() => false) as unknown as () => void,
});
try {
  caps.observeEvent?.(reply("partial findings", 1));
  caps.observeEvent?.(reply("writing the report now"));
  caps.observeEvent?.(reply("writing the report now"));
  assert.equal(child.kills, 1, "a cap must still end the child when every report steer fails");
} finally {
  caps.cleanup();
}
