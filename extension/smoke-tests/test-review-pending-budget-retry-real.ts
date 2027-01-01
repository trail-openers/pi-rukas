import assert from "node:assert/strict";
import { ChildProgress } from "../src/child-progress.ts";
import { defaultConfig } from "../src/lean/config.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { emptyRunningState } from "../src/progress.ts";
import type { CapSession } from "../src/spawn-caps.ts";
import { InFlightTools, createStdoutLineHandler } from "../src/spawn-inflight.ts";
import { cleanupRoots, result, type DispatchSpec } from "./lib/lean-review-fixtures.ts";
import { direct } from "./lib/lean-direct-proof-fixture.ts";

const assistant = (text: string, input: number): PiJsonEvent => ({
  type: "message_end",
  message: { role: "assistant", content: [{ type: "text", text }], usage: { input } },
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

try {
  const cfg = defaultConfig();
  cfg.budgets.review = { turns: 400, tokens: 1_000, minutes: 0 };
  let calls = 0;
  const dispatch = async (spec: DispatchSpec, o) => {
    calls += 1;
    if (calls > 1) return result({ role: "developer", text: "REVIEW: DONE" });
    const state = emptyRunningState(spec.role);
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
      onProgress: o?.onProgress,
      onAgentEnd: () => undefined,
    });
    handler(JSON.stringify(assistant("reading", 500)));
    handler(JSON.stringify(toolResult(600)));
    return result({
      role: "developer",
      text: "still reading",
      ok: false,
      errorStop: { message: "provider refused" },
    });
  };
  const r = await direct(dispatch, { loadConfig: async () => cfg });
  assert.equal(r.outcome?.kind, "error", "the token breach must remain an incomplete review");
  assert.equal(r.children, 1, "the breached review must not be retried");
} finally {
  cleanupRoots();
}
