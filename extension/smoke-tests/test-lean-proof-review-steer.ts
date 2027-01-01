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
import { DEFAULT_BUDGETS, defaultConfig } from "../src/lean/config.ts";
import { handbackOutcome, neededFromLog } from "../src/lean/handback.ts";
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
import {
  BRANCH,
  type DispatchSpec,
  ctxFor,
  cleanupRoots,
  result,
} from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

assert(
  defaultConfig().budgets.review?.tokens === DEFAULT_BUDGETS.review?.tokens &&
    defaultConfig().budgets.review?.turns === DEFAULT_BUDGETS.review?.turns,
  "the review budget comes from the shipped defaults without a new environment knob",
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
  let abortedAtToolResult = false;
  let used = 0;
  let text = "";
  let salvageText = "";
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
      abortedAtToolResult = aborted;
      // A tool-result breach waits for the reviewer's next assistant turn. Give the
      // non-concluding stub that turn; it still emits no agent_end or verdict.
      if (!aborted && events.at(-1)?.type !== "agent_end") {
        const seen = handler(JSON.stringify(assistant("still reading", 0)));
        if (seen.assistantMessageEnd !== null) lastAssistant = seen.assistantMessageEnd;
        used = state.totalTokens;
        aborted = o?.signal?.aborted === true;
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
      salvageText = collapsed.salvageText ?? "";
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
  return { r, steers, aborted, abortedAtToolResult, used, text, salvageText };
}

// A reviewer at the recorded scale gets a report instruction, not a commit instruction, and
// returns a no-findings verdict below the 60M ceiling: 370 turns at about 160k tokens each.
{
  const turns = Array.from({ length: 370 }, (_, i) =>
    assistant(i === 369 ? "REVIEW: DONE" : "read the diff", 160_000),
  );
  const { r, steers, aborted, used } = await drivenReview([...turns, agentEnd(turns)], 60_000_000);
  const lines = steers
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { message?: string });
  assert(
    !aborted && used === 59_200_000 && r.outcome?.kind === "done" && r.outcome.findings === 0,
    `the close-out reviewer answers inside the token budget (${String(aborted)}/${String(used)}/${r.outcome?.kind})`,
  );
  assert(
    lines.length === 2 &&
      /Report your findings now/.test(lines[1]?.message ?? "") &&
      !/Commit your work now/.test(lines[1]?.message ?? ""),
    `the proof seat is told to report, never to commit (${JSON.stringify(lines)})`,
  );
  assert(
    (r.briefs[0]?.prompt ?? "").includes("60000000 cumulative tokens"),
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
  const { r, steers, aborted, abortedAtToolResult, used, text } = await drivenReview(
    [assistant(FINDING, 500), assistant(prose, 0), toolResult(300), toolResult(300)],
    1_000,
  );
  assert(
    !text.includes(FINDING),
    "the no-agent_end result really falls back to only the last assistant message",
  );
  const reason = (r.outcome?.reason ?? "") + (r.outcome?.message ?? "");
  assert(
    !abortedAtToolResult && aborted && used === 1_100 && r.outcome?.kind === "error",
    `tool-result spend waits for the next assistant turn before aborting (${String(abortedAtToolResult)}/${String(aborted)}/${String(used)}/${r.outcome?.kind})`,
  );
  assert(
    /Report your findings now/.test(steers) && !/Commit your work now/.test(steers),
    `the non-concluding reviewer still receives the token close-out (${steers.slice(-300)})`,
  );
  assert(
    /tokens budget 1000 exceeded \(used 1100\)/.test(reason) &&
      /pace=80%/.test(reason) &&
      /findings=401/.test(reason) &&
      reason.includes("add() subtracts its operands"),
    `the stop names its pace point and tokens and keeps the early finding (${reason.slice(0, 500)})`,
  );
  assert(
    (r.outcome?.directSalvage ?? []).length === 401,
    `every finding filed before the stop is kept (${String((r.outcome?.directSalvage ?? []).length)} of 401)`,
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
  const ctx = ctxFor(r.repoRoot, r.baseSha, BRANCH);
  ctx.steps.push(...steps);
  let posted = "";
  await handbackOutcome(
    ctx,
    async (_repoRoot, _issue, body) => {
      posted = body;
    },
    async () => undefined,
  );
  assert(
    posted.includes("later prose 399") && !posted.includes("[truncated"),
    `the posted handback keeps the last salvaged row instead of clipping it (${posted.slice(-300)})`,
  );
  const reloaded = buildOutcome(JSON.parse(JSON.stringify(r.outcome)), "review");
  assert(
    reloaded.directSalvage?.length === 401 &&
      reloaded.directSalvage.some((row) => row.includes("add() subtracts its operands")),
    "the durable outcome reload keeps every finding, including the early one",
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
    if (savedLand === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LEAN_DIRECT_LAND");
    else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = savedLand;
  }
}

// The assistant turn after the crossing tool result can file the finding that the abort preserves.
{
  const { r, aborted, used } = await drivenReview(
    [assistant("reading", 500), toolResult(600), assistant(FINDING, 0)],
    1_000,
  );
  assert(
    aborted && used === 1_100 && r.outcome?.findings === 1 &&
      r.outcome.directSalvage?.some((row) => row.includes("add() subtracts")) === true,
    `the preserved assistant turn reaches the review outcome (${String(aborted)}/${String(used)}/${r.outcome?.findings})`,
  );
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

// Reviewer-controlled salvage is evidence, but it is still untrusted text: credentials must not
// reach the durable outcome or the handback through either grammar-valid or prose-stated rows.
{
  const credential = "sk-ant-api03-aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4bC6d";
  const { r } = await drivenReview(
    [assistant(`HIGH: exposed ${credential}`, 500), toolResult(300), toolResult(300)],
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
  const published = JSON.stringify(r.outcome) + handback;
  assert(
    !published.includes(credential) && published.includes("[REDACTED]"),
    `salvage redacts reviewer-supplied credentials before the outcome and handback (${published.slice(0, 500)})`,
  );
}

// A budget stop with no findings still names the stop and the zero count in the handback.
{
  const { r } = await drivenReview(
    [assistant("still reading", 500), toolResult(300), toolResult(300)],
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
    r.outcome?.findings === 0 &&
      handback.includes("tokens budget 1000 exceeded (used 1100)") &&
      handback.includes("findings=0"),
    `a zero-findings budget stop is not hidden by the certificate (${handback.slice(0, 500)})`,
  );
}

// Unrelated prose is not evidence and must not be retained or parsed across the whole 60M-token
// session. The finding-shaped lines are retained even when they arrive in separate turns.
{
  const noise = "ordinary prose only ".repeat(2_000);
  const { r, salvageText } = await drivenReview(
    [
      assistant(noise, 0),
      assistant(FINDING, 500),
      assistant(noise, 0),
      toolResult(300),
      toolResult(300),
    ],
    1_000,
  );
  assert(
    !salvageText.includes("ordinary prose only") && salvageText.includes("add() subtracts"),
    `salvage retention keeps findings but discards unrelated prose (${salvageText.length} chars)`,
  );
  assert(
    r.outcome?.findings === 1 && (r.outcome?.directSalvage ?? []).length === 1,
    `the bounded salvage still records the finding (${String(r.outcome?.findings)})`,
  );
}

// Bounding unrelated prose must not change the evidence read from headings, denials or findings.
{
  const reply = ["Findings:", "Findings: none", FINDING].join("\n");
  const { r } = await drivenReview([assistant(reply, 500), toolResult(300), toolResult(300)], 1_000);
  assert(
    r.outcome?.findings === 3 && (r.outcome?.directSalvage ?? []).length === 1,
    `bounded salvage preserves heading, denial and finding evidence (${String(r.outcome?.findings)})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-proof-review-steer");
