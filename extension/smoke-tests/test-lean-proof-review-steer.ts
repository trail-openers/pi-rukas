#!/usr/bin/env bun
/**
 * The lean proof seat is paced through the same event and steer seams as a spawned child.
 * An offline stub drives the real review step, budget arm and stdout pump; no Pi child or
 * network is involved. The first row answers at the token close-out. The second never
 * concludes and spends its remaining budget on tool-result usage, so an early finding
 * must survive the stop and reach the handback.
 */
import { PassThrough } from "node:stream";
import { ChildProgress } from "../src/child-progress.ts";
import { defaultConfig } from "../src/lean/config.ts";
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
import { records } from "./lib/lean-direct-proof-record-fixture.ts";
import {
  BOUND_END_DISCLOSURE_STATED_ROWS,
  BOUND_END_REPLY_MAX,
} from "../src/lean-direct-proof-review-bound-end.ts";
import { PROOF_MAX_FINDINGS } from "../src/lean-direct-proof-review-checks.ts";

const SALVAGE_ROW_CAP = PROOF_MAX_FINDINGS + BOUND_END_DISCLOSURE_STATED_ROWS;
const SALVAGE_MAX = BOUND_END_REPLY_MAX;
import {
  BRANCH,
  type DispatchSpec,
  cleanupRoots,
  ctxFor,
  result,
} from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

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

async function drivenReview(
  events: readonly PiJsonEvent[],
  tokens: number,
  conclude?: (steers: string) => readonly PiJsonEvent[] | undefined,
) {
  let steers = "";
  let aborted = false;
  let used = 0;
  let salvageText = "";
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
      const makeSegments = createDispatchSegments as (
        retainAssistantText?: boolean,
      ) => ReturnType<typeof createDispatchSegments>;
      const segments = makeSegments(o?.reviewerSeat === true);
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
      const feed = (event: PiJsonEvent): void => {
        const seen = handler(JSON.stringify(event));
        if (seen.assistantMessageEnd !== null) lastAssistant = seen.assistantMessageEnd;
        used = state.totalTokens;
        aborted = o?.signal?.aborted === true;
      };
      for (const event of events) {
        feed(event);
        if (aborted) break;
        const extra = conclude?.(steers) ?? [];
        for (const next of extra) {
          feed(next);
          if (aborted) break;
        }
        if (extra.length > 0) break;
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
  return { r, steers, aborted, used, salvageText };
}

function handbackFor(r: Awaited<ReturnType<typeof drivenReview>>["r"]) {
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
  return { steps, needed: neededFromLog(steps, r.head) };
}

// AC1/AC3: at the recorded scale the seat gets a report instruction, not a commit instruction,
// and its explicit no-findings verdict is recorded below the unchanged ceiling.
{
  const turns = Array.from({ length: 300 }, () => assistant("read the diff", 160_000));
  const { r, steers, aborted, used } = await drivenReview(turns, 60_000_000, (steers) => {
    if (!steers.includes("Report your findings now")) return undefined;
    const done = assistant("REVIEW: DONE", 0);
    return [done, agentEnd([done])];
  });
  const lines = steers
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { message?: string });
  assert(
    !aborted && used === 48_000_000 && r.outcome?.kind === "done" && r.outcome.findings === 0,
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

// AC2/AC3: a reviewer that never concludes is stopped when tool-result usage crosses the
// ceiling. Its early grammar finding and every later prose finding are kept and disclosed.
{
  const prose = Array.from(
    { length: 7 },
    (_, i) => `HIGH: later prose ${String(i)} states another finding without a check`,
  ).join("\n");
  const { r, steers, aborted, used } = await drivenReview(
    [assistant(FINDING, 500), assistant(prose, 0), toolResult(300), toolResult(300)],
    1_000,
  );
  const reason = (r.outcome?.reason ?? "") + (r.outcome?.message ?? "");
  const { steps, needed } = handbackFor(r);
  assert(
    aborted && used === 1_100 && r.outcome?.kind === "error",
    `tool-result spend reaches the budget hook immediately (${String(aborted)}/${String(used)})`,
  );
  assert(
    /Report your findings now/.test(steers) && !/Commit your work now/.test(steers),
    `the non-concluding reviewer still receives the token close-out (${steers.slice(-300)})`,
  );
  assert(
    /tokens budget 1000 exceeded \(used 1100\)/.test(reason) &&
      /pace=80%/.test(reason) &&
      /findings=8/.test(reason) &&
      reason.includes("add() subtracts its operands"),
    `the stop names its pace point and tokens and keeps the early finding (${reason.slice(0, 500)})`,
  );
  assert(
    (r.outcome?.directSalvage ?? []).length === 8 &&
      (r.outcome?.directSalvage ?? []).some((row) => row.includes("later prose 6")),
    `every finding filed before the stop is kept (${(r.outcome?.directSalvage ?? []).length} of 8)`,
  );
  const reloaded = buildOutcome(JSON.parse(JSON.stringify(r.outcome)), "review");
  assert(
    reloaded.directSalvage?.length === 8 &&
      reloaded.directSalvage.some((row) => row.includes("add() subtracts its operands")),
    "the durable outcome reload keeps every finding, including the early one",
  );
  let posted = "";
  const ctx = ctxFor(r.repoRoot, r.baseSha, BRANCH);
  ctx.steps.push(...steps);
  await handbackOutcome(
    ctx,
    async (_repoRoot, _issue, body) => {
      posted = body;
    },
    async () => undefined,
  );
  assert(
    posted.includes("later prose 6") && posted.includes("add() subtracts its operands"),
    `the posted handback keeps the last salvaged row instead of clipping it (${posted.slice(-300)})`,
  );
  assert(
    needed.includes("tokens budget 1000 exceeded (used 1100)") &&
      needed.includes("add() subtracts its operands") &&
      needed.includes("later prose 6"),
    `the handback says both the budget stop and every finding it kept (${needed.slice(0, 500)})`,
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

// A zero-findings stop still says so; it must not disappear behind a certificate cause.
{
  const { r } = await drivenReview(
    [assistant("still reading", 500), toolResult(300), toolResult(300)],
    1_000,
  );
  const { needed } = handbackFor(r);
  assert(
    r.outcome?.findings === 0 &&
      needed.includes("tokens budget 1000 exceeded (used 1100)") &&
      needed.includes("findings=0"),
    `a zero-findings budget stop is named with its zero count (${needed.slice(0, 300)})`,
  );
  const explicit = await drivenReview(
    [assistant("Findings:\nnone", 500), toolResult(300), toolResult(300)],
    1_000,
  );
  assert(
    explicit.r.outcome?.findings === 0 && (explicit.r.outcome?.reason ?? "").includes("findings=0"),
    `an explicit no-findings section stays zero at the budget stop (${explicit.r.outcome?.findings})`,
  );
}

// Unrelated prose is not evidence and must not be retained across the session. Finding-bearing
// lines survive even when they arrive in separate assistant turns.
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
    `salvage retention keeps findings but discards unrelated prose (${String(salvageText.length)} chars)`,
  );
  assert(
    r.outcome?.findings === 1 && (r.outcome?.directSalvage ?? []).length === 1,
    `the bounded salvage still records the finding (${String(r.outcome?.findings)})`,
  );
}

// Headings and denials retain the parser's context when a stopped reply is read evidence-first.
{
  const reply = ["Findings:", "Findings: none", FINDING].join("\n");
  const { r } = await drivenReview(
    [assistant(reply, 500), toolResult(300), toolResult(300)],
    1_000,
  );
  assert(
    r.outcome?.findings === 3 && (r.outcome?.directSalvage ?? []).length === 1,
    `bounded salvage preserves heading, denial and finding evidence (${String(r.outcome?.findings)})`,
  );
}

// A replayed agent_end does not duplicate a turn, but a new turn with the same text still counts.
{
  const first = assistant(FINDING, 500);
  const { r, salvageText } = await drivenReview(
    [first, first, agentEnd([first]), assistant(FINDING, 0), toolResult(300), toolResult(300)],
    1_000,
  );
  assert(
    r.outcome?.findings === 2 && salvageText.split("FINDING:").length === 3,
    `salvage suppresses replay without dropping a distinct repeated turn (${String(r.outcome?.findings)})`,
  );
}

// Reviewer-controlled salvage is untrusted text: credentials must not reach the outcome or handback.
{
  const credential = "sk-ant-api03-aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4bC6d";
  const { r, salvageText } = await drivenReview(
    [assistant(`HIGH: exposed ${credential}`, 500), toolResult(300), toolResult(300)],
    1_000,
  );
  const { needed } = handbackFor(r);
  const published = JSON.stringify(r.outcome) + needed + salvageText;
  const reloaded = buildOutcome(
    JSON.parse(JSON.stringify({ ...r.outcome, directSalvage: [`HIGH: exposed ${credential}`] })),
    "review",
  );
  assert(
    !published.includes(credential) &&
      published.includes("[REDACTED]") &&
      !JSON.stringify(reloaded).includes(credential),
    `salvage redacts reviewer-supplied credentials before the outcome and handback (${published.slice(0, 500)})`,
  );
}

// Grammar-valid findings are durable evidence too: redaction belongs at the record boundary, not
// only on the display rows built by the salvage arm.
{
  const credential = "sk-ant-api03-aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY2zA4bC6d";
  const finding = `FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | exposed ${credential}`;
  const { r, salvageText } = await drivenReview(
    [assistant(finding, 500), toolResult(300), toolResult(300)],
    1_000,
  );
  const saved = records(r.repoRoot);
  const published = JSON.stringify(r.outcome) + JSON.stringify(saved) + salvageText;
  assert(
    saved.length === 1 && !published.includes(credential) && published.includes("[REDACTED]"),
    `grammar-valid durable findings are redacted (${JSON.stringify(saved).slice(0, 500)})`,
  );
}

// A reviewer-controlled reply cannot grow salvage, the durable rows or the posted handback without
// bound. The overflow is counted rather than silently disappearing, and the normal fence clip stays.
{
  const reply = Array.from(
    { length: 400 },
    (_, i) => `HIGH: bounded ${String(i)} ${"x".repeat(180)}`,
  ).join("\n");
  const { r, salvageText } = await drivenReview(
    [assistant(reply, 500), toolResult(300), toolResult(300)],
    1_000,
  );
  const { steps, needed } = handbackFor(r);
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
    salvageText.length <= SALVAGE_MAX &&
      (r.outcome?.directSalvage ?? []).length <= SALVAGE_ROW_CAP &&
      (r.outcome?.findings ?? 0) < 400,
    `the reviewer reply is bounded in salvage and durable rows (${String(salvageText.length)}/${String((r.outcome?.directSalvage ?? []).length)}/${String(r.outcome?.findings)})`,
  );
  assert(
    (needed.includes("more not listed") || posted.includes("more not listed")) &&
      (needed.includes("salvage input truncated") || posted.includes("salvage input truncated")) &&
      posted.length < 5000,
    `the oversized handback says what is omitted without disabling its size limit (${String(posted.length)})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-proof-review-steer");
