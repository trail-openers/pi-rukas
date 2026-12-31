#!/usr/bin/env bun
/** Caller tool-call caps and two-promise steer replies end with partial output. */

import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import type { Writable } from "node:stream";
import { childHandles } from "../src/async-jobs-registry.ts";
import { ChildProgress } from "../src/child-progress.ts";
import { steerChild } from "../src/dispatch-steer.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { emptyRunningState } from "../src/progress.ts";
import { wireChildBounds } from "../src/spawn-child-bounds.ts";
import { wireReviewSupervisors } from "../src/spawn-review-supervisors.ts";
import { createStdoutLineHandler, InFlightTools } from "../src/spawn-inflight.ts";
import { wireToolCallCap } from "../src/spawn-tool-call-cap.ts";
import { isPromiseOnlyReport } from "../src/steer-reply-watch.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
const assert = (condition: boolean, message: string): void => {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
};

function fixture() {
  const lines: string[] = [];
  const kills: string[] = [];
  let exited = false;
  let bound = false;
  const stdin = {
    write: (line: string) => {
      lines.push(line);
      return true;
    },
  } as unknown as Writable;
  const child = {
    stdin,
    pid: undefined,
    exitCode: null,
    signalCode: null,
    kill: (signal: string) => {
      kills.push(signal);
      exited = true;
      return true;
    },
  } as unknown as ChildProcess;
  return {
    child,
    stdin,
    lines,
    kills,
    exited: () => exited,
    bound: () => bound,
    armBound: () => {
      bound = true;
    },
  };
}

const assistant = (text: string, tool = false): PiJsonEvent =>
  ({
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "text", text },
        ...(tool
          ? [
              {
                type: "toolCall",
                id: `call-${text.length}`,
                name: "read",
                arguments: {},
              },
            ]
          : []),
      ],
    },
  }) as PiJsonEvent;

const result = (): DispatchResult => ({
  role: "explore",
  ok: true,
  text: "(no output)",
  toolUses: [],
  ms: 1,
  exitCode: 0,
});

assert(
  isPromiseOnlyReport("writing the report now"),
  "recognises the incident's promise-only reply",
);
assert(
  isPromiseOnlyReport("I’ll write the final report now."),
  "recognises curly-apostrophe promises",
);
assert(
  !isPromiseOnlyReport("I found the writer and will report the diff."),
  "does not classify a substantive report",
);

{
  const f = fixture();
  const steers: string[] = [];
  const cap = wireToolCallCap({
    child: f.child,
    stdin: f.stdin,
    cap: 2,
    graceTurns: 2,
    onSteer: (message) => {
      steers.push(message);
      return true;
    },
    armBound: f.armBound,
    boundArmed: f.bound,
    reported: () => false,
    exited: f.exited,
  });
  cap.observe(assistant("first", true));
  assert(steers.length === 0 && f.kills.length === 0, "below the cap nothing fires");
  cap.observe(assistant("second", true));
  assert(
    steers.length === 1 && steers[0]?.includes("tool-call cap of 2"),
    "the cap tells the child to report",
  );
  assert(f.kills.length === 0, "the cap does not kill before the grace turns");
  assert(!f.bound(), "the cap's report steer does not arm the killing bound");
  cap.observe(assistant("still working"));
  assert(f.kills.length === 0, "one further turn is inside the grace window");
  cap.observe(assistant("partial findings"));
  assert(f.kills.length === 1, "the bounded further turn ends the child");
  assert(f.bound(), "the cap arms the killing bound when it ends the child");
  const out = result();
  cap.apply(out, () => {});
  assert(out.killCause === "child-bound", "the cap has a structured harness cause");
  assert(out.text === "partial findings", "the cap returns the last partial output");
}

{
  const f = fixture();
  const steers: string[] = [];
  const cap = wireToolCallCap({
    child: f.child,
    stdin: f.stdin,
    cap: 2,
    graceTurns: 5,
    onSteer: (message) => {
      steers.push(message);
      return true;
    },
    armBound: f.armBound,
    boundArmed: f.bound,
    reported: () => false,
    exited: f.exited,
  });
  const replayed = assistant("one logical call", true);
  replayed.message = {
    ...replayed.message!,
    content: [
      { type: "toolCall", id: "shared-call", name: "bash", arguments: { command: "ls" } },
    ],
  };
  cap.observe(replayed);
  cap.observe(replayed);
  const execution = {
    type: "tool_execution_start",
    toolCallId: "shared-call",
    toolName: "bash",
    args: { command: "ls" },
  } as PiJsonEvent;
  cap.observe(execution);
  cap.observe(execution);
  assert(steers.length === 0, "retried message and execution events count once");
  const errored = assistant("errored call", true);
  errored.message = {
    ...errored.message!,
    stopReason: "error",
    content: [{ type: "toolCall", id: "errored-call", name: "read", arguments: {} }],
  };
  cap.observe(errored);
  assert(steers.length === 0, "an errored assistant message executes no tool call");
  const distinct = assistant("second logical call", true);
  distinct.message = {
    ...distinct.message!,
    content: [
      {
        type: "toolCall",
        id: "shared-call",
        name: "bash",
        arguments: { command: "make test" },
      },
    ],
  };
  cap.observe(distinct);
  assert(steers.length === 1, "the same id with different arguments is a distinct call");
}

{
  const f = fixture();
  const bounds = wireChildBounds({
    child: f.child,
    opts: {},
    armBound: f.armBound,
    boundArmed: f.bound,
    reported: () => false,
    exited: f.exited,
  });
  childHandles.set("promise-child", {
    stdin: f.stdin,
    label: "explore",
    role: "explore",
  });
  bounds.observe(assistant("found the relevant files"));
  steerChild("promise-child", "report now", "pm-tool");
  bounds.observe(assistant("writing the report now"));
  assert(f.kills.length === 0, "the first promise-only reply does not end the child");
  steerChild("promise-child", "report now again", "pm-tool");
  bounds.observe(assistant("I'll write the report now"));
  assert(f.kills.length === 1, "the second promise-only reply ends the child");
  const out = result();
  bounds.apply(out, () => {});
  assert(out.killCause === "child-bound", "the steer bound has a structured harness cause");
  assert(
    out.text === "found the relevant files",
    "the steer bound delivers the substantive partial output",
  );
  bounds.stop();
  childHandles.delete("promise-child");
}

{
  const f = fixture();
  const steers: string[] = [];
  const supervisors = wireReviewSupervisors({
    child: f.child,
    role: "explore",
    opts: {
      toolCallCap: 1,
      toolCallCapGraceTurns: 1,
      onSteer: (message) => {
        steers.push(message);
        return true;
      },
    },
    completePrompt: () => {},
    armBound: f.armBound,
    boundArmed: f.bound,
    reported: () => false,
    willRetry: () => false,
    usage: () => ({ turns: 0, tokens: 0 }),
    boundMs: 0,
    exited: f.exited,
  }).supervisors;
  supervisors.observe(assistant("capped call", true));
  assert(steers.length === 1, "the real supervisor wiring arms the caller cap");
  supervisors.observe(assistant("integrated partial output"));
  const out = result();
  supervisors.apply(out, () => {}, () => {});
  assert(f.kills.length === 1, "the real supervisor wiring stops at the grace turn");
  assert(out.text === "integrated partial output", "the real supervisor path retains partial output");
}

{
  const f = fixture();
  const opts: { onRawEvent?: (event: PiJsonEvent) => void } = {};
  const supervisors = wireReviewSupervisors({
    child: f.child,
    role: "explore",
    opts,
    completePrompt: () => {},
    armBound: f.armBound,
    boundArmed: f.bound,
    reported: () => false,
    willRetry: () => false,
    usage: () => ({ turns: 0, tokens: 0 }),
    boundMs: 0,
    exited: f.exited,
  }).supervisors;
  opts.onRawEvent = () => {};
  childHandles.set("ordering-child", { stdin: f.stdin, label: "explore", role: "explore" });
  let automatic = true;
  const handler = createStdoutLineHandler({
    start: 0,
    inFlightTools: new InFlightTools(),
    childProgress: new ChildProgress(),
    appendStderr: () => {},
    runningState: emptyRunningState("explore"),
    caps: {} as never,
    budgetProgress: { onAssistantTurn: () => {} } as never,
    onRawEvent: supervisors.observeEarly,
    onProgress: () => {
      if (!automatic) return;
      automatic = false;
      steerChild("ordering-child", "report", "driver-slow-notice");
    },
    onAgentEnd: () => {},
  });
  const event = assistant("writing the report now");
  handler(JSON.stringify(event));
  supervisors.observeLate(event);
  steerChild("ordering-child", "report again", "pm-tool");
  handler(JSON.stringify(event));
  supervisors.observeLate(event);
  assert(f.kills.length === 0, "the turn that triggered a steer is not counted as its reply");
  steerChild("ordering-child", "report once more", "pm-tool");
  handler(JSON.stringify(event));
  supervisors.observeLate(event);
  assert(f.kills.length === 1, "two actual promise replies end the child");
  supervisors.apply(result(), () => {}, () => {});
  childHandles.delete("ordering-child");
}

{
  const f = fixture();
  const bounds = wireChildBounds({
    child: f.child,
    opts: { toolCallCap: 1, toolCallCapGraceTurns: 5, onSteer: () => true },
    armBound: f.armBound,
    boundArmed: f.bound,
    reported: () => false,
    exited: f.exited,
  });
  childHandles.set("cap-promise-child", {
    stdin: f.stdin,
    label: "explore",
    role: "explore",
  });
  bounds.observe(assistant("capped call", true));
  steerChild("cap-promise-child", "report now", "pm-tool");
  bounds.observe(assistant("writing the report now"));
  steerChild("cap-promise-child", "report now again", "pm-tool");
  bounds.observe(assistant("writing the report now again"));
  assert(f.kills.length === 1, "two promise replies still end a child at its tool cap");
  const out = result();
  bounds.apply(out, () => {});
  assert(out.text === "capped call", "the cap and steer paths retain the partial output");
  bounds.stop();
  childHandles.delete("cap-promise-child");
}

{
  const child = {
    stdin: undefined,
    kill: () => true,
  } as unknown as ChildProcess;
  let error: unknown;
  let bounds: ReturnType<typeof wireChildBounds> | undefined;
  try {
    bounds = wireChildBounds({
      child,
      opts: {},
      armBound: () => {},
      boundArmed: () => false,
      reported: () => false,
      exited: () => false,
    });
  } catch (err) {
    error = err;
  }
  assert(error === undefined, "a child without a stdin handle is still supervised");
  bounds?.stop();
}

{
  const spawn = readFileSync(new URL("../src/spawn.ts", import.meta.url), "utf8");
  const inflight = readFileSync(new URL("../src/spawn-inflight.ts", import.meta.url), "utf8");
  assert(
    spawn.includes("onRawEvent: reviewSupervisors.supervisors.observeEarly") &&
      spawn.includes("reviewSupervisors.supervisors.observeLate(res.parsed)"),
    "the real spawn uses the early/late supervisor seams",
  );
  assert(
    inflight.indexOf("onRawEvent?.(parsed)") < inflight.indexOf("ingestEvent("),
    "raw observation precedes progress-driven steers",
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
