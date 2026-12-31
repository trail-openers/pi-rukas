#!/usr/bin/env bun
/** Regression rows for rejected plan dispatches and requested-model backfill. */

import type { MechanicalInventory } from "../src/plan-draft.ts";
import { runGapGateLoop } from "../src/plan-gaps.ts";
import { runInvestigation } from "../src/plan-investigate.ts";
import { childDurationFromDispatch } from "../src/plan-timing.ts";
import { collapseDispatch } from "../src/spawn-segments.ts";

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
const investigationArgs = {
  type: "feature" as const,
  descriptor: DESC,
  repoRoot: process.cwd(),
  inv: INV,
  priorContext: [],
  codeIdentifiers: ["plan-tool"],
  statFn: async () => ({}),
};

// spawnSpecialist backfills result.model from the requested model when a child
// fails before an assistant turn. That is not a Pi-reported observation.
{
  const result = collapseDispatch(
    { finalAgentEnd: () => null, observed: () => 0 } as never,
    null,
    "explore",
    42,
    1,
    "transport failed",
  );
  result.model = "requested-model";
  const row = childDurationFromDispatch("failed-child", result, Date.now());
  assert(row.model === undefined, "a requested-model backfill is not reported as Pi telemetry");
}

// The collapse boundary keeps Pi's metadata even if the public field is later
// overwritten by the requested-model fallback.
{
  const result = collapseDispatch(
    { finalAgentEnd: () => null, observed: () => 0 } as never,
    { message: { role: "assistant", model: "pi-reported-model", content: [] } } as never,
    "explore",
    42,
    0,
    "",
  );
  result.model = "requested-model";
  const row = childDurationFromDispatch("reported-child", result, Date.now());
  assert(row.model === "pi-reported-model", "Pi-reported metadata survives the spawn fallback");
}

// A spawn-level rejection becomes a failed child observation without losing the
// other children's rows or changing the barrier's parallel scheduling.
{
  const dispatch = ((_pi: unknown, spec: { role: string; prompt: string }) => {
    const duplicate = spec.prompt.includes("DUPLICATE RISK CHECK");
    const rejected = duplicate || spec.prompt.includes("interfaces-and-contracts");
    if (rejected) return Promise.reject(new Error("spawn transport failed"));
    return Promise.resolve({
      role: spec.role,
      ok: true,
      text: duplicate ? "DUPLICATE_RISK: none" : "summary",
      toolUses: duplicate ? [] : [validItem],
      ms: 1,
      exitCode: 0,
    });
  }) as never;
  try {
    const result = await runInvestigation(dispatch, {} as never, investigationArgs);
    assert(result.findings.length === 3, "a rejected angle still returns every investigation finding");
    assert(
      result.findings.find((f) => f.name === "interfaces-and-contracts")?.durationMs !== undefined &&
        Number.isFinite(
          result.findings.find((f) => f.name === "interfaces-and-contracts")?.durationMs,
        ),
      "a rejected angle retains its duration row",
    );
    assert(
      result.duplicateRiskTiming !== undefined && result.duplicateCheck === "failed",
      "a rejected duplicate-risk child retains its row and failed verdict",
    );
  } catch {
    assert(false, "a rejected investigation dispatch still produces an InvestigationResult");
  }
}

// The gate uses the same failure shape: gate-unavailable, with the failed round
// recorded instead of a rejected phase losing its only observation.
{
  const dispatch = (async () => {
    throw new Error("spawn transport failed");
  }) as never;
  try {
    const result = await runGapGateLoop(dispatch, () => "review", 1, () => {});
    assert(result.capReason === "gate-unavailable", "a rejected gate dispatch is gate-unavailable");
    assert(
      result.rounds.length === 1 && Number.isFinite(result.rounds[0]?.durationMs),
      "a rejected gate round retains its duration row",
    );
  } catch {
    assert(false, "a rejected gate dispatch still returns a gap-gate result");
  }
}

// A rejected strict-format retry is a second, tagged observation, not a lost
// round or a replaced first-round row.
{
  let call = 0;
  const dispatch = (async () => {
    call++;
    if (call === 1) return { ok: true, text: "not structured", toolUses: [], ms: 1 };
    throw new Error("retry transport failed");
  }) as never;
  const result = await runGapGateLoop(dispatch, () => "review", 1, () => {});
  assert(
    result.rounds.length === 2 &&
      result.rounds[0]?.retry === false &&
      result.rounds[1]?.retry === true &&
      Number.isFinite(result.rounds[1]?.durationMs),
    "a rejected strict retry retains both gate-round rows",
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
