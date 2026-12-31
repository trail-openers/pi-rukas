#!/usr/bin/env bun
/**
 * Per-child plan timing rows: names, failures, models, and report read-back.
 * The measured baseline used by the timing fixtures is 89 barrier groups /
 * 320 children, 67 percent straggler spread, 3.6/8.8-minute straggler tax,
 * and 664/1014-second p90/p95; those are measurements, not targets.
 */
import { formatFailReport } from "../src/async-jobs-report.ts";
import {
  isPlanChildDurationShape,
  recordPlanChildDispatch,
  replayedPlanChildDurations,
} from "../src/plan-child-timing.ts";
import { runPlanPipelineTimed } from "../src/plan-driver-entry.ts";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { duplicateRiskHalt } from "../src/plan-driver-phases.ts";
import { runInvestigation } from "../src/plan-investigate.ts";
import { renderPlanResult } from "../src/plan-report.ts";
import {
  installNoPlanCacheStub,
  installOfflineVipuneStub,
} from "./plan-test-stubs.ts";
import type { PlanResult } from "../src/plan-types.ts";
import { parseReportDetails } from "./plan-report-read.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

{
  const result: PlanResult = {
    type: "feature",
    title: "timing report",
    spec: "body",
    gaps: [],
    priorContext: [],
    filed: false,
    timings: [{ phase: "total", ms: 100 }],
    childDurations: [
      { name: "interfaces-and-contracts", kind: "investigation", durationMs: 1250, model: "angle-model" },
      { name: "test-surface", kind: "investigation", durationMs: 20 },
      { name: "plan-duplicate-risk", kind: "investigation", durationMs: 30, model: "cached-model", replayed: true },
      { name: "plan-gap-gate-1", kind: "gap-gate", round: 1, durationMs: 40, model: "gate-model" },
      { name: "plan-gap-gate-1r", kind: "gap-gate", round: 1, retry: true, durationMs: 50 },
    ],
  };
  const rendered = renderPlanResult(result, true);
  assert(
    rendered.indexOf("=== TIMINGS ===") < rendered.indexOf("=== CHILD DURATIONS ==="),
    "report: child section immediately follows the phase totals",
  );
  assert(
    rendered.includes("interfaces-and-contracts") &&
      rendered.includes("model=angle-model") &&
      rendered.includes("replayed-from-cache") &&
      rendered.includes("strict-retry"),
    "report: full angle, model, replay, and retry cases render",
  );
  const details = parseReportDetails(rendered);
  const rows = details.childDurations as
    | { name: string; durationMs?: number; model?: string; replayed?: boolean; retry?: boolean }[]
    | undefined;
  assert(details.childDurationsRendered === true && rows?.length === 5, "report reader: named childDurations key");
  assert(
    rows?.some((row) => row.name === "interfaces-and-contracts" && row.durationMs === 1250 && row.model === "angle-model") === true &&
      rows.some((row) => row.name === "test-surface" && row.model === undefined) &&
      rows.some((row) => row.replayed === true && row.model === "cached-model") &&
      rows.some((row) => row.retry === true),
    "report reader: present, absent, replayed, and retry rows recover",
  );
}

{
  const rows: unknown[] = [];
  await recordPlanChildDispatch(
    () => Promise.reject(new Error("forced dispatch failure")),
    { name: "failed-angle", kind: "investigation" },
    (row) => rows.push(row),
  ).catch(() => undefined);
  assert(
    rows.length === 1 &&
      typeof (rows[0] as { durationMs?: unknown }).durationMs === "number" &&
      (rows[0] as { durationMs: number }).durationMs >= 0,
    "timing helper: a rejected child still earns a finite row",
  );
  const legacy = replayedPlanChildDurations({
    findings: [{ name: "legacy-angle" }],
    duplicateRisk: { level: "none" },
  });
  assert(
    legacy.every((row) => row.durationMs === undefined && row.model === undefined && row.replayed),
    "timing helper: legacy replay never invents zeroes or models",
  );
  assert(!isPlanChildDurationShape({ name: "bad", kind: "investigation", durationMs: -1 }), "timing helper: invalid cached rows are refused");
}

{
  const previousCacheSetting = process.env.PI_ENSEMBLE_PLAN_CACHE;
  process.env.PI_ENSEMBLE_PLAN_CACHE = "0";
  const failure = new Error("spawn transport failed");
  let caught: unknown;
  try {
    await runPlanPipelineTimed(
      {} as never,
      { descriptor: "add a plan tool in extension/src/plan-tool.ts" },
      process.cwd(),
      {},
      async (_pi, _input, _root, _base, opts) => {
        await recordPlanChildDispatch(
          () => Promise.reject(failure),
          { name: "interfaces-and-contracts", kind: "investigation" },
          (row) => opts.childDurations.push(row),
        );
        throw new Error("unreachable");
      },
    );
  } catch (error) {
    caught = error;
  } finally {
    if (previousCacheSetting === undefined) delete process.env.PI_ENSEMBLE_PLAN_CACHE;
    else process.env.PI_ENSEMBLE_PLAN_CACHE = previousCacheSetting;
  }
  const rows = (caught as Error & { childDurations?: { name: string; durationMs?: number }[] })
    .childDurations;
  assert(caught === failure, "pipeline: a rejected dispatch keeps its original rejection");
  assert(
    rows?.length === 1 && rows[0]?.name === "interfaces-and-contracts" &&
      typeof rows[0]?.durationMs === "number" && rows[0].durationMs >= 0,
    "pipeline: a rejected dispatch retains its earned child row",
  );
  const report = formatFailReport("job", "plan-driver", caught as Error);
  assert(
    report.includes("=== CHILD DURATIONS ===") && report.includes("interfaces-and-contracts"),
    "failure report: the earned child row is reachable by the caller",
  );
}

{
  const row = { name: "angle", kind: "investigation" as const, durationMs: 4, model: "m" };
  const halt = duplicateRiskHalt({
    type: "feature",
    descriptor: "add a tool in extension/src/plan-tool.ts",
    rationale: "duplicate",
    priorContext: [],
    failedAngles: [],
    timings: [],
    childDurations: [row],
  });
  assert(halt.childDurations?.[0]?.durationMs === 4 && halt.childDurations[0]?.model === "m", "halt builder: earned rows are forwarded directly");
}

{
  const angleToolUse = {
    name: "report_plan_item",
    arguments: { kind: "acceptance-criterion", text: "criterion", angle: "x" },
  };
  let angle = 0;
  const observed: unknown[] = [];
  const dispatch = ((
    _pi: unknown,
    spec: { role: string; prompt: string },
  ) => {
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return Promise.resolve({
        role: "explore",
        ok: true,
        text: "DUPLICATE_RISK: none",
        toolUses: [],
        ms: 5,
        model: "duplicate-model",
        exitCode: 0,
      });
    }
    angle++;
    if (angle === 2) {
      return Promise.resolve({
        role: "explore",
        ok: false,
        text: "",
        toolUses: [],
        ms: 13,
        exitCode: 143,
        killCause: "timeout" as const,
      });
    }
    return Promise.resolve({
      role: "explore",
      ok: true,
      text: "summary",
      toolUses: [angleToolUse],
      ms: 7,
      model: "angle-model",
      exitCode: 0,
    });
  }) as never;
  const investigation = await runInvestigation(dispatch, {} as never, {
    type: "feature",
    descriptor: "add a start_plan_driver tool for the plan pipeline in extension/src/plan-tool.ts",
    repoRoot: process.cwd(),
    inv: { memory: [], related: [], errors: [] },
    priorContext: [],
    codeIdentifiers: ["plan-tool.ts"],
    statFn: async () => ({}),
    straggler: { graceMs: "off" },
    onChildDuration: (row) => observed.push(row),
  });
  const rows = investigation.childDurations ?? [];
  assert(rows.length === angle + 1 && observed.length === rows.length, "investigation: every child earns a row");
  assert(rows.some((row) => row.name === "plan-duplicate-risk" && row.model === "duplicate-model"), "investigation: duplicate model is reported");
  assert(rows.some((row) => row.name === "interfaces-and-contracts"), "investigation: angle uses its full name, not the truncated label");
  const killed = rows.find((row) => row.durationMs === 13);
  assert(!!killed && killed.model === undefined, "investigation: killed child keeps duration and absent model");
  assert(
    investigation.findings.some((finding) => finding.durationMs === 13 && finding.model === undefined),
    "investigation: finding persists the killed child's observations",
  );
}

{
  installOfflineVipuneStub();
  installNoPlanCacheStub();
  process.env.PI_ENSEMBLE_FORGE = "none";
  const controller = new AbortController();
  setPlanDispatch(((
    _pi: unknown,
    spec: { role: string; prompt: string },
  ) => {
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) controller.abort();
    const duplicate = spec.prompt.includes("DUPLICATE RISK CHECK");
    return Promise.resolve({
      role: spec.role,
      ok: true,
      text: duplicate ? "DUPLICATE_RISK: none" : "VERDICT: READY",
      toolUses: duplicate
        ? []
        : spec.role === "adversarial-developer"
          ? []
          : [{
              name: "report_plan_item",
              arguments: { kind: "acceptance-criterion", text: "criterion", angle: "x" },
            }],
      ms: 9,
      exitCode: 0,
    });
  }) as never);
  const result = await runPlanPipeline(
    {} as never,
    { descriptor: "add a start_plan_driver tool for the plan pipeline in extension/src/plan-tool.ts", dryRun: true },
    process.cwd(),
    { signal: controller.signal },
  );
  assert(
    !!result.cancelled && (result.childDurations?.length ?? 0) > 0,
    "cancellation: rows earned before the kill remain on the halted result",
  );
  assert(
    renderPlanResult(result, true).includes("=== CHILD DURATIONS ==="),
    "cancellation: the rendered report includes the earned rows",
  );
  setPlanDispatch(null);
  delete process.env.PI_ENSEMBLE_FORGE;
}

console.log(`\nexit ${exit}`);
process.exit(exit);
