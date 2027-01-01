#!/usr/bin/env bun
/**
 * The lean proof seat is paced through the same event and steer seams as a spawned child.
 *
 * These rows use the real review step, `armChildBounds`, `createStdoutLineHandler` and stdin
 * delivery. The reviewer is a stub: it never has to spawn Pi or spend a token. The first row
 * answers at the token close-out; the second keeps working, spends the rest of its budget on a
 * tool result, and is stopped with its early finding intact.
 */
import { PassThrough } from "node:stream";
import { ChildProgress } from "../src/child-progress.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import { buildOutcome } from "../src/lean/state-outcome.ts";
import type { Step } from "../src/lean/state.ts";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import { emptyRunningState } from "../src/progress.ts";
import type { CapSession } from "../src/spawn-caps.ts";
import { InFlightTools, createStdoutLineHandler } from "../src/spawn-inflight.ts";
import { collapseDispatch, createDispatchSegments } from "../src/spawn-segments.ts";
import { armChild } from "./lib/budget-progress-harness.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { REGRESSION_CHECK, direct } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { FINDING } from "./lib/lean-proof-seat-shared.ts";
import { type DispatchSpec, cleanupRoots, result } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

assert(
  defaultConfig().budgets.review?.tokens === 60_000_000,
  "the shipped 60M review budget is unchanged",
);

function assistant(text: string, input: number): PiJsonEvent {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      stopReason: "toolUse",
      content: [{ type: "text", text }],
      usage: { input },
    },
  };
}

function toolResult(input: number): PiJsonEvent {
  return {
    type: "message_end",
    message: {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "bash",
      content: [{ type: "text", text: "ok" }],
      usage: { input },
    },
  };
}

function agentEnd(turns: readonly PiJsonEvent[]): PiJsonEvent {
  return {
    type: "agent_end",
    messages: turns.flatMap((event) =>
      event.type === "message_end" && event.message?.role === "assistant" ? [event.message] : [],
    ),
  };
}

async function drivenReview(events: readonly PiJsonEvent[], tokens: number) {
  let steers = "";
  let aborted = false;
  let used = 0;
  let text = "";
  const segments = createDispatchSegments(true);
  const cfg = defaultConfig();
  cfg.budgets.review = { turns: 400, tokens, minutes: 0 };
  const r = await direct(
    async (spec: DispatchSpec, o) => {
      const stdin = new PassThrough();
      stdin.on("data", (chunk: Buffer) => {
        steers += chunk.toString("utf8");
      });
      const state = emptyRunningState(spec.role);
      const bounds = armChild({
        role: spec.role,
        cwd: spec.cwd,
        stdin,
        start: Date.now(),
        tokens: () => state.totalTokens,
        opts: o ?? {},
      });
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
        budgetProgress: bounds,
        onProgress: o?.onProgress,
        onAgentEnd: () => undefined,
        observeSegment: segments.observe,
      });
      for (const event of events) {
        const seen = handler(JSON.stringify(event));
        if (seen.assistantMessageEnd !== null) lastAssistant = seen.assistantMessageEnd;
        used = state.totalTokens;
        aborted = o?.signal?.aborted === true;
        if (aborted) break;
      }
      bounds.stop();
      const collapsed = collapseDispatch(
        segments,
        lastAssistant,
        "developer",
        0,
        aborted ? null : 0,
        "",
      );
      text = collapsed.text;
      put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
      return result({
        ...collapsed,
        role: "developer",
        ok: !aborted,
        exitCode: aborted ? null : 0,
        ...(aborted ? { killCause: "abort" as const } : {}),
        usage: state.usage,
      });
    },
    { loadConfig: async () => cfg },
  );
  return { r, steers, aborted, used, text };
}

// A reviewer that answers at 80% gets a report instruction, not a commit instruction, and the
// review is a recorded no-findings verdict below the ceiling.
{
  const turns = [
    assistant("read the diff", 250),
    assistant("read the checks", 250),
    assistant("write the verdict", 250),
    assistant("REVIEW: DONE", 50),
  ];
  const { r, steers, aborted, used } = await drivenReview([...turns, agentEnd(turns)], 1_000);
  const lines = steers
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { message?: string });
  assert(
    !aborted && used === 800 && r.outcome?.kind === "done" && r.outcome.findings === 0,
    `the close-out reviewer answers inside the token budget (${String(aborted)}/${String(used)}/${r.outcome?.kind})`,
  );
  assert(
    lines.length === 2 &&
      /Report your findings now/.test(lines[1]?.message ?? "") &&
      !/Commit your work now/.test(lines[1]?.message ?? ""),
    `the proof seat is told to report, never to commit (${JSON.stringify(lines)})`,
  );
  assert(
    (r.briefs[0]?.prompt ?? "").includes("1000 cumulative tokens"),
    "the brief states the same token ceiling the driver arms",
  );
}

// A reviewer that never concludes is stopped when tool-result usage crosses the ceiling. The
// early finding is in an earlier assistant message; with no agent_end, result.text has only the
// later prose, so a last-message-only salvage loses it.
{
  const prose = Array.from(
    { length: 400 },
    (_, i) => `HIGH: later prose ${String(i)} states another finding without a check`,
  ).join("\n");
  const { r, steers, aborted, used, text } = await drivenReview(
    [assistant(FINDING, 500), assistant(prose, 0), toolResult(300), toolResult(300)],
    1_000,
  );
  assert(
    !text.includes(FINDING),
    "the no-agent_end result really falls back to only the last assistant message",
  );
  const reason = (r.outcome?.reason ?? "") + (r.outcome?.message ?? "");
  assert(
    aborted && used === 1_100 && r.outcome?.kind === "error",
    `tool-result spend reaches the budget hook immediately (${String(aborted)}/${String(used)}/${r.outcome?.kind})`,
  );
  assert(
    /Report your findings now/.test(steers) && !/Commit your work now/.test(steers),
    `the non-concluding reviewer still receives the token close-out (${steers.slice(-300)})`,
  );
  assert(
    /tokens budget 1000 exceeded \(used 1100\)/.test(reason) &&
      /findings=401/.test(reason) &&
      reason.includes("add() subtracts its operands"),
    `the stop names its pace point and tokens and keeps the early finding (${reason.slice(0, 500)})`,
  );
  const steps: Step[] = [
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 1,
      outcome: { kind: "delivered", directHead: r.head },
    },
    {
      key: "7:review:0",
      state: "review",
      startedAt: 2,
      outcome: r.outcome ?? { kind: "error", message: r.threw?.message ?? "missing" },
    },
  ];
  const handback = neededFromLog(steps, r.head);
  const reloaded = buildOutcome(JSON.parse(JSON.stringify(r.outcome)), "review");
  assert(
    reloaded.directSalvage?.some((row) => row.includes("add() subtracts its operands")) === true,
    "the durable outcome reload keeps the early finding, not just the in-memory row",
  );
  assert(
    handback.includes("tokens budget 1000 exceeded (used 1100)") &&
      handback.includes("add() subtracts its operands"),
    `the handback says both the budget stop and the finding it kept (${handback.slice(0, 500)})`,
  );

  const savedLand = process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
  process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
  try {
    const withheld = steps.map((step) =>
      step.state === "review"
        ? {
            ...step,
            outcome: {
              ...step.outcome,
              directCertificate: { causes: ["review-incomplete"] },
            },
          }
        : step,
    ) as unknown as Step[];
    const withCertificate = neededFromLog(withheld, r.head);
    assert(
      withCertificate.includes("tokens budget 1000 exceeded (used 1100)") &&
        withCertificate.includes("add() subtracts its operands") &&
        !withCertificate.includes("certificate withholds"),
      `a certificate cause cannot hide the budget stop or its finding (${withCertificate.slice(0, 500)})`,
    );
  } finally {
    if (savedLand === undefined)
      Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LEAN_DIRECT_LAND");
    else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = savedLand;
  }
}

// A prose-only budget stop is still a finding the handback must carry, even though it has no
// grammar-valid check or command to put in the structured finding record.
{
  const { r } = await drivenReview(
    [assistant("HIGH: add() subtracts its operands", 500), toolResult(300), toolResult(300)],
    1_000,
  );
  const steps: Step[] = [
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 1,
      outcome: { kind: "delivered", directHead: r.head },
    },
    {
      key: "7:review:0",
      state: "review",
      startedAt: 2,
      outcome: r.outcome ?? { kind: "error", message: r.threw?.message ?? "missing" },
    },
  ];
  const handback = neededFromLog(steps, r.head);
  assert(
    r.outcome?.findings === 1 && handback.includes("HIGH: add() subtracts its operands"),
    `a prose-stated finding reaches the handback (${handback.slice(0, 500)})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-proof-review-steer");
