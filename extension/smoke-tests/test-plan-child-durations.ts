#!/usr/bin/env bun
/** Per-child and per-gate-round observability for the compiled plan pipeline. */

import type { MechanicalInventory } from "../src/plan-draft.ts";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { cancelledResult } from "../src/plan-driver-cancel.ts";
import { phaseTimer } from "../src/plan-driver-halt.ts";
import { runGapGateLoop } from "../src/plan-gaps.ts";
import { runInvestigation } from "../src/plan-investigate.ts";
import { investigationDurationRows } from "../src/plan-timing.ts";
import { collapseDispatch } from "../src/spawn-segments.ts";
import { isCacheEntry } from "../src/plan-investigation-guard.ts";
import { renderPlanResult } from "../src/plan-report.ts";
import type { PlanResult } from "../src/plan-types.ts";
import { parseReportDetails } from "./plan-report-read.ts";
import {
  FILING_ROOT,
  GAP_CRITICAL,
  installCountingDispatch,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  newPlanCache,
  pipeline,
  teardownPlanCache,
} from "./plan-test-stubs.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const INV: MechanicalInventory = { memory: [], related: [], errors: [] };
const DESC = "add a plan timing probe in extension/src/plan-tool.ts";
const validItem = {
  name: "report_plan_item",
  arguments: { kind: "acceptance-criterion", text: "the timing row exists", angle: "x" },
};

// The production dispatch collapse exposes the same wall-clock field plan rows consume.
{
  const result = collapseDispatch(
    { finalAgentEnd: () => null, observed: () => 0 } as never,
    null,
    "explore",
    42,
    0,
    "",
  );
  assert(result.durationMs === 42, "dispatch results carry a finite durationMs");
  assert(result.model === undefined, "dispatch results do not invent an unreported model id");
}

// Investigation rows use the full angle name, not the truncated dispatch label.
{
  const dispatch = ((_pi: unknown, spec: { role: string; prompt: string }) => {
    const duplicate = spec.prompt.includes("DUPLICATE RISK CHECK");
    const killed = spec.prompt.includes("interfaces-and-contracts");
    return Promise.resolve({
      role: spec.role,
      ok: !killed,
      text: duplicate ? "DUPLICATE_RISK: none" : "summary",
      toolUses: duplicate || killed ? [] : [validItem],
      durationMs: duplicate ? 11 : killed ? 23 : 17,
      ms: 999,
      exitCode: killed ? 143 : 0,
      ...(killed ? { killCause: "timeout" as const } : {}),
      reportedModel: duplicate ? "duplicate-model" : killed ? "killed-model" : "angle-model",
    });
  }) as never;
  const result = await runInvestigation(dispatch, {} as never, {
    type: "feature",
    descriptor: DESC,
    repoRoot: process.cwd(),
    inv: INV,
    priorContext: [],
    codeIdentifiers: ["plan-tool"],
    statFn: async () => ({}),
  });
  assert(result.findings.length === 3, "all feature angles ran");
  assert(
    result.findings.every((f) => Number.isFinite(f.durationMs) && (f.durationMs ?? -1) >= 0),
    "every investigation finding carries a finite non-negative durationMs",
  );
  assert(
    result.findings.some((f) => f.name === "interfaces-and-contracts" && f.durationMs === 23),
    "a killed angle keeps its duration row and full angle name",
  );
  assert(
    result.findings.every((f) => f.model === (f.name === "interfaces-and-contracts" ? "killed-model" : "angle-model")),
    "reported model ids are retained without a default",
  );
  assert(
    result.duplicateRiskTiming?.durationMs === 11 && result.duplicateRiskTiming.model === "duplicate-model",
    "the duplicate-risk child has its own duration/model row",
  );
}

// A failed duplicate-risk child still earns its own row.
{
  const dispatch = ((_pi: unknown, spec: { role: string; prompt: string }) => {
    const duplicate = spec.prompt.includes("DUPLICATE RISK CHECK");
    return Promise.resolve({
      role: spec.role,
      ok: !duplicate,
      text: duplicate ? "" : "summary",
      toolUses: duplicate ? [] : [validItem],
      durationMs: duplicate ? 13 : 17,
      ms: 999,
      exitCode: duplicate ? 143 : 0,
      ...(duplicate ? { killCause: "timeout" as const } : {}),
    });
  }) as never;
  const result = await runInvestigation(dispatch, {} as never, {
    type: "feature",
    descriptor: DESC,
    repoRoot: process.cwd(),
    inv: INV,
    priorContext: [],
    codeIdentifiers: ["plan-tool"],
    statFn: async () => ({}),
  });
  assert(
    result.duplicateRiskTiming?.durationMs === 13 && result.duplicateCheck === "failed",
    "a failed duplicate-risk child keeps its duration row",
  );
}

// An unparseable gate round and its strict retry are separate rows.
{
  const replies = ["not structured", "VERDICT: READY"];
  let call = 0;
  const dispatch = ((_spec: { role: string; prompt: string }, opts?: { label?: string }) => {
    const label = opts?.label ?? "";
    return Promise.resolve({
      ok: true,
      text: replies[call++] ?? "VERDICT: READY",
      toolUses: [],
      durationMs: label.endsWith("r") ? 29 : 19,
      reportedModel: label.endsWith("r") ? "retry-model" : "gate-model",
    });
  }) as never;
  const result = await runGapGateLoop(dispatch, () => "review", 1, () => {});
  assert(result.rounds.length === 2, "the initial and strict-retry gate rounds are both recorded");
  assert(
    result.rounds[0]?.name === "plan-gap-gate-1" && result.rounds[0].retry === false,
    "the initial gate row keeps its label and round",
  );
  assert(
    result.rounds[1]?.name === "plan-gap-gate-1r" &&
      result.rounds[1].retry === true &&
      result.rounds[1].round === 1 &&
      result.rounds[1].durationMs === 29 &&
      result.rounds[1].model === "retry-model",
    "the strict-retry row is tagged and carries its own duration/model",
  );
}

// A failed gate dispatch is still a round, not a missing observation.
{
  const dispatch = (async () => ({
    ok: false,
    text: "",
    toolUses: [],
    durationMs: 31,
    killCause: "timeout" as const,
  })) as never;
  const result = await runGapGateLoop(dispatch, () => "review", 1, () => {});
  assert(
    result.rounds.length === 1 &&
      result.rounds[0]?.durationMs === 31 &&
      result.rounds[0].name === "plan-gap-gate-1",
    "a failed gate round retains its duration row",
  );
}

// The rendered report exposes the rows after the unchanged phase totals.
{
  const result = {
    type: "feature",
    title: "timing report",
    spec: "body",
    gaps: [],
    priorContext: [],
    filed: false,
    timings: [{ phase: "total", ms: 100 }],
    childDurations: [
      { name: "interfaces-and-contracts", durationMs: 17, model: "angle-model" },
      { name: "prior-art", durationMs: 9, replayed: true },
    ],
    gateRounds: [
      { name: "plan-gap-gate-1", durationMs: 19, model: "gate-model", round: 1, retry: false },
      { name: "plan-gap-gate-1r", durationMs: 29, round: 1, retry: true },
    ],
  } as PlanResult;
  const report = renderPlanResult(result, true);
  assert(report.indexOf("=== TIMINGS ===") < report.indexOf("=== CHILD/ROUND DURATIONS ==="), "the duration section follows TIMINGS");
  assert(report.includes("interfaces-and-contracts"), "the report uses the untruncated angle name");
  assert(report.includes("strict retry"), "the report tags the strict retry");
  assert(report.includes("angle-model") && report.includes("replayed"), "the report shows models and cache replay");
  const details = parseReportDetails(report);
  assert(Array.isArray(details.childDurations) && details.childDurations.length === 2, "parseReportDetails recovers child duration rows");
  assert(Array.isArray(details.gateRounds) && details.gateRounds.length === 2, "parseReportDetails recovers gate round rows");
  assert(details.durationsRendered === true, "parseReportDetails exposes the rendered duration key");
  const cancelled = renderPlanResult({ ...result, cancelled: { by: "test", phase: "investigate" } }, true);
  assert(cancelled.includes("=== TIMINGS ==="), "cancelled reports retain the phase totals");
  assert(
    cancelled.indexOf("=== TIMINGS ===") < cancelled.indexOf("=== CHILD/ROUND DURATIONS ==="),
    "cancelled reports place duration rows after TIMINGS",
  );
  assert(cancelled.includes("=== CHILD/ROUND DURATIONS ==="), "cancelled reports retain earned duration rows");
}

// Cache validation is backward compatible, but never admits malformed telemetry.
{
  const entry = () => ({
    key: "k",
    createdAt: 1,
    inventory: { memory: [], related: [], errors: [] },
    barrier: {
      findings: [
        {
          name: "angle",
          ok: true,
          text: "ok",
          toolUses: [],
          durationMs: 12,
          model: "model-a",
        },
      ],
      neverClaimDisclosure: [],
      duplicateRiskTiming: { name: "plan-duplicate-risk", durationMs: 8 },
    },
    gaps: [],
    reviewed: { fileable: true, title: "T", spec: "B", priorContext: [] },
  });
  assert(isCacheEntry(entry()) === true, "valid duration/model fields and absent model ids are cache-valid");
  const legacy = entry();
  delete (legacy.barrier.findings[0] as Record<string, unknown>).durationMs;
  delete (legacy.barrier.findings[0] as Record<string, unknown>).model;
  delete (legacy.barrier as Record<string, unknown>).duplicateRiskTiming;
  assert(isCacheEntry(legacy) === true, "legacy entries without telemetry remain valid");
  for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY, "12"]) {
    const malformed = entry();
    (malformed.barrier.findings[0] as Record<string, unknown>).durationMs = value;
    assert(isCacheEntry(malformed) === false, `malformed duration ${String(value)} is a cache miss`);
  }
  const badModel = entry();
  (badModel.barrier.findings[0] as Record<string, unknown>).model = 42;
  assert(isCacheEntry(badModel) === false, "a non-string model id is a cache miss");
  const multilineModel = entry();
  (multilineModel.barrier.findings[0] as Record<string, unknown>).model = "bad\nmodel";
  assert(isCacheEntry(multilineModel) === false, "a model id with a line terminator is a cache miss");
  const blankModel = entry();
  (blankModel.barrier.findings[0] as Record<string, unknown>).model = "   ";
  assert(isCacheEntry(blankModel) === false, "a whitespace-only model id is a cache miss");
  const badReviewedChild = entry();
  (badReviewedChild.reviewed as Record<string, unknown>).childDurations = [
    { name: "angle", durationMs: -1 },
  ];
  assert(isCacheEntry(badReviewedChild) === false, "malformed reviewed child telemetry is a cache miss");
  const badReviewedRound = entry();
  (badReviewedRound.reviewed as Record<string, unknown>).gateRounds = [
    { name: "plan-gap-gate-1", durationMs: 4, round: 1, retry: "yes" },
  ];
  assert(isCacheEntry(badReviewedRound) === false, "malformed reviewed gate telemetry is a cache miss");
}

// Replay never turns missing or zero telemetry into a reported zero duration.
{
  const barrier = { findings: [{ name: "zero", durationMs: 0 }], duplicateRiskTiming: undefined };
  assert(investigationDurationRows(barrier).length === 1, "a fresh zero measurement remains observable");
  assert(investigationDurationRows(barrier, true).length === 0, "a cached zero is omitted rather than reported");
  const replayed = investigationDurationRows(
    {
      findings: [{ name: "legacy-angle", durationMs: 12 }],
      duplicateRiskTiming: { name: "plan-duplicate-risk", durationMs: 8 },
    },
    true,
  );
  assert(
    replayed.length === 2 &&
      replayed.every((row) => row.replayed === true && row.model === undefined),
    "replayed rows preserve absent model ids instead of defaulting them",
  );
}

// Cancellation forwards the rows captured by the investigation phase.
{
  const controller = new AbortController();
  controller.abort();
  const { timed, finishTimings } = phaseTimer();
  await timed("investigate", async () => ({
    findings: [{ name: "angle", durationMs: 17, model: "angle-model" }],
    duplicateRiskTiming: { name: "plan-duplicate-risk", durationMs: 11 },
  }), (value) => ({ childDurations: investigationDurationRows(value) }));
  const result = cancelledResult(
    controller.signal,
    { descriptor: DESC } as never,
    "investigate",
    [],
    finishTimings(),
  );
  assert(
    result.childDurations?.length === 2 &&
      result.childDurations.every((row) => Number.isFinite(row.durationMs)),
    "post-investigate cancellation retains every earned child row",
  );
}

// The real driver cancellation boundary retains the barrier's rows.
{
  installOfflineVipuneStub();
  installNoPlanCacheStub();
  installForgeStub();
  const controller = new AbortController();
  setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
    const duplicate = spec.prompt.includes("DUPLICATE RISK CHECK");
    if (!duplicate) controller.abort();
    return Promise.resolve({
      role: spec.role,
      ok: true,
      text: duplicate ? "DUPLICATE_RISK: none" : "summary",
      toolUses: duplicate ? [] : [validItem],
      durationMs: duplicate ? 11 : 17,
      ms: 1,
      exitCode: 0,
    });
  }) as never);
  const result = await runPlanPipeline(
    {} as never,
    { descriptor: DESC, dryRun: true },
    await FILING_ROOT,
    { signal: controller.signal },
  );
  assert(result.cancelled?.phase === "investigate", "the abort is observed at the investigation boundary");
  assert(
    result.childDurations?.length === 4 &&
      result.childDurations.every((row) => Number.isFinite(row.durationMs) && row.durationMs >= 0),
    "post-barrier cancellation keeps every investigation row",
  );
  setPlanDispatch(null);
}

// A cache hit replays the measured rows and marks them; it never invents zeroes.
{
  await newPlanCache();
  installOfflineVipuneStub();
  installCountingDispatch(GAP_CRITICAL, undefined, "cached-model");
  const first = await pipeline({ dryRun: true });
  assert(first.childDurations !== undefined && first.childDurations.length > 0, "the dry run earned child rows");
  const reused = await pipeline();
  assert(reused.investigationReused !== undefined, "the second run reused the cached investigation");
  assert(
    reused.childDurations !== undefined &&
      reused.childDurations.length === first.childDurations?.length &&
      reused.childDurations.every(
        (row) => row.replayed === true && row.durationMs > 0 && row.model === "cached-model",
      ),
    "cache replay preserves positive durations and marks every row replayed",
  );
  assert(
    reused.gateRounds !== undefined &&
      reused.gateRounds.every((row) => row.replayed !== true && row.model === "cached-model"),
    "a cache hit still records fresh gate-round observations",
  );
  await teardownPlanCache();
}

// Verbatim confirmation forwards the cached child and gate rows as replayed data.
{
  await newPlanCache();
  installOfflineVipuneStub();
  installForgeStub();
  installCountingDispatch("VERDICT: READY", undefined, "cached-model");
  const dry = await pipeline({ dryRun: true });
  const filed = await pipeline({ reviewedDigest: dry.reviewedDigest });
  assert(filed.filed === true, "the reviewed dry run filed verbatim");
  assert(
    filed.childDurations !== undefined &&
      filed.childDurations.length > 0 &&
      filed.childDurations.every(
        (row) => row.replayed === true && row.durationMs > 0 && row.model === "cached-model",
      ),
    "verbatim filing replays cached child durations",
  );
  assert(
    filed.gateRounds !== undefined &&
      filed.gateRounds.length > 0 &&
      filed.gateRounds.every(
        (row) => row.replayed === true && row.durationMs > 0 && row.model === "cached-model",
      ),
    "verbatim filing replays cached gate-round durations",
  );
  await teardownPlanCache();
}

console.log(`\nexit ${exit}`);
process.exit(exit);
