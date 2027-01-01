#!/usr/bin/env bun
/** Tool-call and promise-only reply bounds for one spawned child. */

import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { Writable } from "node:stream";
import {
  createActivitySupervision,
  isPromiseOnlyReport,
  notifySteer,
} from "../src/spawn-activity.ts";
import { classifyDispatchOutcome } from "../src/adversarial-classify.ts";
import { childHandles, registerChildHandle } from "../src/async-jobs-registry.ts";
import { steerChild } from "../src/dispatch-steer.ts";
import { emptyRunningState } from "../src/progress.ts";
import { armCapSession, declareKillFlags } from "../src/spawn-watchdog.ts";
import { classifyFailureCause } from "../src/work-driver-failure-taxonomy.ts";
import { lensRetryAllowed } from "../src/lens-review-child-kill-cause.ts";
import { failedLensRow } from "../src/lens-review-child-failure.ts";
import { infraFailureResult } from "../src/adversarial-retry.ts";
import { retryLadderKillCause } from "../src/work-driver-adversarial-fanout-capkill.ts";
import { applyRunBoundPartial } from "../src/spawn-repeat-bound.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

function harness(cap?: number, graceTurns = 1) {
  const child = { stdin: { write: () => true } } as unknown as ChildProcess;
  const stdin = child.stdin as unknown as Writable;
  const steers: string[] = [];
  const kills: ChildProcess[] = [];
  let armed = false;
  let state = { turns: 0, toolCalls: 0 };
  const activity = createActivitySupervision({
    child,
    stdin,
    state: () => state,
    ...(cap === undefined ? {} : { cap, graceTurns }),
    onSteer: (message, source) => {
      steers.push(message);
      notifySteer(stdin, message, source);
    },
    armBound: () => {
      armed = true;
    },
    boundArmed: () => armed,
    exited: () => false,
    reported: () => false,
    kill: (target) => kills.push(target),
  });
  return {
    activity,
    steers,
    kills,
    setState: (next: { turns: number; toolCalls: number }) => {
      state = next;
    },
  };
}

function assistant(text: string, withTool = false) {
  return {
    type: "message_end" as const,
    message: {
      role: "assistant" as const,
      content: [
        { type: "text" as const, text },
        ...(withTool ? [{ type: "toolCall" as const, id: "call", name: "read" }] : []),
      ],
    },
  };
}

// AC2: the cap steers once, then the bounded number of further turns ends the child.
{
  const h = harness(2, 2);
  h.setState({ turns: 1, toolCalls: 1 });
  h.activity.observeEvent({ type: "tool_execution_start", toolCallId: "one" });
  assert(h.steers.length === 0, "below the cap there is no report steer");
  h.setState({ turns: 1, toolCalls: 2 });
  h.activity.observeEvent({ type: "tool_execution_start", toolCallId: "two" });
  assert(h.steers.length === 1 && /tool-call cap/i.test(h.steers[0] ?? ""), "the cap tells the child to report");
  h.setState({ turns: 2, toolCalls: 2 });
  h.activity.observeEvent(assistant("still working"));
  assert(h.kills.length === 0, "the first further turn is inside the grace window");
  h.setState({ turns: 3, toolCalls: 2 });
  h.activity.observeEvent(assistant("partial findings"));
  assert(h.kills.length === 1, "the bounded further turn ends the child");
  const result = {
    role: "explore",
    ok: false,
    text: "(no output)",
    toolUses: [],
    ms: 1,
    exitCode: null,
  } as DispatchResult;
  h.activity.apply(result, () => undefined);
  assert(result.killCause === "tool-call-cap", "the cap kill has a specific cause");
  assert(result.text === "partial findings", "the partial assistant output is retained");
  const stale = { ...result, text: "opening sentence", killCause: undefined } as DispatchResult;
  h.activity.apply(stale, () => undefined);
  assert(stale.text === "partial findings", "a stale collapsed opening is replaced by the latest partial output");
  h.activity.stop();
}

// AC3: two steers, each answered only by a promise to report, end with output.
{
  const h = harness();
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 1, toolCalls: 0 });
  h.activity.observeEvent(assistant("writing the report now"));
  assert(h.kills.length === 0, "one promise-only reply is not enough");
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 2, toolCalls: 0 });
  h.activity.observeEvent(assistant("I'll write the report now"));
  assert(h.kills.length === 1, "two promise-only replies end the child");
  const result = {
    role: "explore",
    ok: false,
    text: "(no output)",
    toolUses: [],
    ms: 1,
    exitCode: null,
  } as DispatchResult;
  h.activity.apply(result, () => undefined);
  assert(result.killCause === undefined, "a promise-only end is not a provider/cap failure");
  assert(result.endedAsDone === "reported" && result.ok === true, "the partial result is delivered as completed output");
  assert(result.text === "I'll write the report now", "the last partial output is retained");
  h.activity.stop();
}

// AC3 keeps earlier findings rather than replacing them with the final promise.
{
  const h = harness();
  h.setState({ turns: 1, toolCalls: 0 });
  h.activity.observeEvent(assistant("partial findings"));
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 2, toolCalls: 0 });
  h.activity.observeEvent(assistant("writing the report now"));
  h.setState({ turns: 3, toolCalls: 0 });
  h.activity.observeEvent(assistant("writing the report now"));
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 4, toolCalls: 0 });
  h.activity.observeEvent(assistant("I'll write the report now"));
  const result = {
    role: "explore",
    ok: false,
    text: "(no output)",
    toolUses: [],
    ms: 1,
    exitCode: null,
  } as DispatchResult;
  h.activity.apply(result, () => undefined);
  assert(result.text === "partial findings", "promise-only endings retain the earlier substantive output");
  h.activity.stop();
}

// A substantive reply with no steer pending also breaks the sequence.
{
  const h = harness();
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 1, toolCalls: 0 });
  h.activity.observeEvent(assistant("writing the report now"));
  h.setState({ turns: 2, toolCalls: 0 });
  h.activity.observeEvent(assistant("I will read the next file"));
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 3, toolCalls: 0 });
  h.activity.observeEvent(assistant("I'll write the report now"));
  assert(h.kills.length === 0, "an unsolicited substantive reply resets the promise sequence");
  h.activity.stop();
}

// Real reports are not promise-only acknowledgements.
{
  const h = harness();
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 1, toolCalls: 0 });
  h.activity.observeEvent(assistant("Report: the build is broken"));
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 2, toolCalls: 0 });
  h.activity.observeEvent(assistant("Report: 3 issues found"));
  assert(h.kills.length === 0, "substantive reports do not trigger the promise-only kill");
  h.activity.stop();
}

// Tool work retires older steers instead of letting them combine with later promises.
{
  const h = harness();
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 1, toolCalls: 1 });
  h.activity.observeEvent(assistant("I will read the next file", true));
  h.setState({ turns: 2, toolCalls: 1 });
  h.activity.observeEvent(assistant("writing the report now"));
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 3, toolCalls: 1 });
  h.activity.observeEvent(assistant("I'll write the report now"));
  assert(h.kills.length === 0, "tool work breaks the old promise-only sequence");
  h.activity.stop();
}

// The cap's own report demand is not a promise-only steer reply.
{
  const h = harness(1, 3);
  h.setState({ turns: 1, toolCalls: 1 });
  h.activity.observeEvent({ type: "tool_execution_start", toolCallId: "one" });
  h.setState({ turns: 2, toolCalls: 1 });
  h.activity.observeEvent(assistant("writing the report now"));
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 3, toolCalls: 1 });
  h.activity.observeEvent(assistant("I'll write the report now"));
  assert(h.kills.length === 0, "the cap steer does not feed the promise-only tracker");
  h.setState({ turns: 4, toolCalls: 1 });
  h.activity.observeEvent(assistant("final report"));
  assert(h.kills.length === 1, "the cap still ends the child after its grace turns");
  const result = {
    role: "explore",
    ok: false,
    text: "final report",
    toolUses: [],
    ms: 1,
    exitCode: null,
  } as DispatchResult;
  h.activity.apply(result, () => undefined);
  assert(
    result.killCause === "tool-call-cap" && result.endedAsDone !== "reported",
    "the cap outcome is not hidden by a promise-only ending",
  );
  h.activity.stop();
}

// A final agent_end report is newer than the earlier partial assistant text.
{
  const h = harness(1, 1);
  h.setState({ turns: 1, toolCalls: 1 });
  h.activity.observeEvent({ type: "tool_execution_start", toolCallId: "one" });
  h.setState({ turns: 2, toolCalls: 1 });
  h.activity.observeEvent(assistant("partial findings"));
  h.activity.observeEvent({
    type: "agent_end",
    messages: [
      {
        role: "assistant",
        content: [{ type: "text", text: "final report" }],
      },
    ],
  } as never);
  const result = {
    role: "explore",
    ok: false,
    text: "(no output)",
    toolUses: [],
    ms: 1,
    exitCode: null,
  } as DispatchResult;
  h.activity.apply(result, () => undefined);
  assert(result.text === "final report", "agent_end supplies the retained partial report");
  const collapsed = { ...result, text: "final report", killCause: undefined } as DispatchResult;
  h.activity.apply(collapsed, () => undefined);
  assert(collapsed.text === "final report", "a valid final result is not overwritten by stale text");
  h.activity.stop();
}

// AC3 through the real dispatch_steer registry, not only the direct test seam.
{
  const child = new EventEmitter() as ChildProcess;
  const kills: string[] = [];
  const stdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  Object.assign(child, {
    stdin,
    exitCode: null,
    signalCode: null,
    kill: (signal: string) => {
      kills.push(signal);
      return true;
    },
  });
  const state = { turns: 0, toolCalls: 0 };
  const activity = createActivitySupervision({
    child,
    stdin,
    state: () => state,
    armBound: () => undefined,
    exited: () => false,
    reported: () => false,
    kill: (target) => kills.push(target === child ? "SIGTERM" : "other"),
  });
  const key = "issue-1961-steer";
  registerChildHandle(key, stdin, "explore", "explore");
  try {
    steerChild(key, "report now", "pm-tool");
    state.turns = 1;
    activity.observeEvent(assistant("writing the report now") as never);
    steerChild(key, "report now", "pm-tool");
    state.turns = 2;
    activity.observeEvent(assistant("I'll write the report now") as never);
    assert(kills.length === 1, "two registry-delivered promise-only replies end the child");
  } finally {
    childHandles.delete(key);
    activity.stop();
  }
}

// The caps master switch disables the activity kills as well as the tool ceiling.
{
  const previous = process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  process.env.PI_ENSEMBLE_DISPATCH_CAPS = "0";
  const h = harness();
  try {
    h.activity.observeSteer("report now", "pm-tool");
    h.setState({ turns: 1, toolCalls: 0 });
    h.activity.observeEvent(assistant("writing the report now"));
    h.activity.observeSteer("report now", "pm-tool");
    h.setState({ turns: 2, toolCalls: 0 });
    h.activity.observeEvent(assistant("I'll write the report now"));
    assert(h.kills.length === 0, "PI_ENSEMBLE_DISPATCH_CAPS=0 disables promise-only kills");
  } finally {
    h.activity.stop();
    if (previous === undefined) delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
    else process.env.PI_ENSEMBLE_DISPATCH_CAPS = previous;
  }
}

// A substantive answer breaks the promise-only sequence and clears old steers.
{
  const h = harness();
  h.activity.observeSteer("report now", "pm-tool");
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 1, toolCalls: 0 });
  h.activity.observeEvent(assistant("I will read the next file"));
  h.setState({ turns: 2, toolCalls: 0 });
  h.activity.observeEvent(assistant("writing the report now"));
  h.activity.observeSteer("report now", "pm-tool");
  h.setState({ turns: 3, toolCalls: 0 });
  h.activity.observeEvent(assistant("I'll write the report now"));
  assert(h.kills.length === 0, "a substantive reply prevents stale steers from causing a later kill");
  h.activity.stop();
}

// The spawn's cap-session seam feeds the same observer, not just the pure object.
{
  const child = new EventEmitter() as ChildProcess;
  const kills: string[] = [];
  const stdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  Object.assign(child, {
    stdin,
    exitCode: null,
    signalCode: null,
    kill: (signal: string) => {
      kills.push(signal);
      return true;
    },
  });
  const runningState = emptyRunningState("explore");
  const steers: string[] = [];
  const caps = armCapSession(child, declareKillFlags(), {
    role: "explore",
    runningState,
    toolCallCap: 1,
    toolCallCapGraceTurns: 1,
    onSteer: (message) => steers.push(message),
    armBound: () => undefined,
    reported: () => false,
  });
  runningState.turns = 1;
  runningState.toolUses = 1;
  runningState.usage.toolCalls = 1;
  caps.observeEvent?.({ type: "tool_execution_start", toolCallId: "one" } as never);
  assert(steers.length === 1, "armCapSession wires the caller's tool-call cap into the event stream");
  runningState.turns = 2;
  caps.observeEvent?.(assistant("partial") as never);
  assert(kills.length === 1, "the wired cap ends the child after its grace turn");
  caps.cleanup();
}

assert(isPromiseOnlyReport("writing the report now"), "the report-promise recognizer accepts the incident wording");
assert(isPromiseOnlyReport("I’m going to write the report now"), "the recognizer accepts going-to phrasing");
assert(isPromiseOnlyReport("I will be writing the report now:"), "the recognizer accepts will-be phrasing and punctuation");
assert(!isPromiseOnlyReport("I will now read the next file"), "ordinary work is not a promise-only reply");
assert(!isPromiseOnlyReport("Report: the build is broken"), "a real report is not a promise");
assert(!isPromiseOnlyReport("Report: 3 issues found"), "a report with findings is not a promise");
assert(
  !isPromiseOnlyReport("I will write the report and then review the files"),
  "a follow-up review is not a promise-only reply",
);
assert(
  !isPromiseOnlyReport("I will write the report and then commit the changes"),
  "a follow-up commit is not a promise-only reply",
);

const cappedResult = {
  role: "explore",
  ok: false,
  text: "partial",
  toolUses: [],
  ms: 1,
  exitCode: 1,
  killCause: "tool-call-cap",
} as DispatchResult;
assert(
  classifyFailureCause({ kind: "dispatch-failed", killCause: "tool-call-cap" }).cause ===
    "self-killed:tool-call-cap",
  "the driver taxonomy recognizes the tool-call cap without retrying it",
);
assert(classifyDispatchOutcome(cappedResult).shouldRetry === false, "the adversarial classifier does not retry a cap kill");
assert(lensRetryAllowed(cappedResult) === false, "lens review does not retry a cap kill");
assert(
  retryLadderKillCause(cappedResult) === undefined,
  "the tool-call cap stays out of the watchdog retry ladder",
);
const infra = infraFailureResult(1, "review", cappedResult, classifyDispatchOutcome(cappedResult), {
  start: 0,
  usage: undefined,
  lastTranscript: undefined,
  lastModel: undefined,
  toRoundRecords: () => [],
});
assert(infra.killCause === "tool-call-cap", "the synthesized infra result retains the cap cause");
const lensRow = failedLensRow({
  lens: "activity",
  result: { ...cappedResult, text: "partial review" },
  attempts: 1,
  findings: [],
  startMs: 0,
  boundMs: undefined,
});
assert(
  lensRow.blocked === false && lensRow.summary === "partial review",
  "a cap-killed lens keeps its partial review instead of discarding it",
);
const boundedResult = { ...cappedResult, role: "code-review-specialist" } as DispatchResult;
applyRunBoundPartial(boundedResult, {
  role: "code-review-specialist",
  usage: () => ({ turns: 7, tokens: 11 }),
});
assert(
  boundedResult.boundedPartial?.bound === "tool-call-cap" &&
    boundedResult.boundedPartial.turns === 7 &&
    boundedResult.boundedPartial.tokens === 11,
  "reviewer cap kills retain their bounded partial-output facts",
);

console.log(`\nexit ${exit}`);
process.exit(exit);
