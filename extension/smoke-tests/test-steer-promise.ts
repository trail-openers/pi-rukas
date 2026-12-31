#!/usr/bin/env bun
/** AC5: two promise-only answers to consecutive steers end the child. */
import { childHandles } from "../src/async-jobs-registry.ts";
import {
  clearSteerResponsesForTesting,
  observeSteerResponse,
  restorePartialReport,
  steerChild,
} from "../src/dispatch-steer.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}
const response = (text: string): PiJsonEvent => ({
  type: "message_end",
  message: { role: "assistant", content: [{ type: "text", text }] },
});
clearSteerResponsesForTesting();
let kills = 0;
const lines: string[] = [];
childHandles.set("promise-child", {
  stdin: { write: (line: string) => lines.push(line) } as never,
  label: "explore",
  role: "explore",
  kill: () => {
    kills += 1;
  },
});
observeSteerResponse("promise-child", response("partial findings"));
assert(steerChild("promise-child", "report now", "pm-tool").delivered, "first steer lands");
observeSteerResponse("promise-child", response("writing the report now"));
assert(kills === 0, "one promise-only answer does not end the child");
assert(steerChild("promise-child", "report now", "pm-tool").delivered, "second steer lands");
observeSteerResponse("promise-child", response("I'll write the report now"));
assert(kills === 1, "two consecutive promise-only answers end the child");
assert(lines.length === 2, "both steers reached the child");
const partial = { text: "I'll write the report now" };
restorePartialReport("promise-child", partial as never);
assert(partial.text === "partial findings", "the forced stop preserves the substantive partial report");
childHandles.delete("promise-child");
clearSteerResponsesForTesting();
console.log(`\nexit ${exit}`);
process.exit(exit);
