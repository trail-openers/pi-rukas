import assert from "node:assert/strict";
import { ChildProgress } from "../src/child-progress.ts";
import { armBudget } from "../src/lean/step-budget.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { emptyRunningState } from "../src/progress.ts";
import type { CapSession } from "../src/spawn-caps.ts";
import { InFlightTools, createStdoutLineHandler } from "../src/spawn-inflight.ts";
import { collapseDispatch, createDispatchSegments } from "../src/spawn-segments.ts";

const finding = "FINDING: HIGH | proof-checks/a.sh | bun test a | final finding";
const assistant = (text: string, input: number): PiJsonEvent => ({
  type: "message_end",
  message: {
    role: "assistant",
    stopReason: "toolUse",
    content: [{ type: "text", text }],
    usage: { input },
  },
});
const toolResult = (input: number): PiJsonEvent => ({
  type: "message_end",
  message: {
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "bash",
    content: [{ type: "text", text: "ok" }],
    usage: { input },
  },
});

const first = assistant("reading", 500);
const last = assistant(finding, 0);
const agentEnd = {
  type: "agent_end",
  messages: [first.message, last.message],
} as PiJsonEvent;
const budget = armBudget({ turns: 400, tokens: 1000, minutes: 0 });
const segments = createDispatchSegments(true);
const state = emptyRunningState("developer");
let lastAssistant: PiJsonEvent | null = null;
const handler = createStdoutLineHandler({
  start: Date.now(),
  inFlightTools: new InFlightTools(),
  childProgress: new ChildProgress(),
  appendStderr: () => undefined,
  runningState: state,
  caps: {
    loopObserver: undefined,
    toolResultObserver: undefined,
    tokenBudgetTracker: undefined,
    turnNudge: undefined,
  } as unknown as CapSession,
  budgetProgress: { onAssistantTurn: () => undefined, stop: () => undefined },
  onProgress: budget.opts.onProgress,
  onAgentEnd: () => undefined,
  observeSegment: segments.observe,
});

for (const event of [first, toolResult(600), last, agentEnd]) {
  if (budget.opts.signal?.aborted === true) break;
  const seen = handler(JSON.stringify(event));
  if (seen.assistantMessageEnd !== null) lastAssistant = seen.assistantMessageEnd;
}
const collapsed = collapseDispatch(
  segments,
  lastAssistant,
  "developer",
  0,
  budget.opts.signal?.aborted === true ? null : 0,
  "",
);
assert.ok(
  collapsed.text.includes("final finding"),
  "a tool-result budget abort must not discard the assistant turn carrying the finding",
);
