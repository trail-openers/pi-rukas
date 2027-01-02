#!/usr/bin/env bun
/** Offline acceptance regressions for plan-angle delivery and cache replay. */

import { findingFromDispatch } from "../src/plan-angle-finding.ts";
import { degradedRows, planAngleDisclosure } from "../src/plan-degraded.ts";
import {
  PLAN_DEGRADED_FAILURE,
  PLAN_KILLED_FAILURE,
  type AngleFindings,
} from "../src/plan-findings.ts";
import { reaskDegradedAngles } from "../src/plan-degraded-reask.ts";
import { draftSpec } from "../src/plan-draft.ts";
import { gapGatePrompt } from "../src/plan-gate-prompt.ts";
import { isCacheEntry } from "../src/plan-investigation-guard.ts";
import { runInvestigation } from "../src/plan-investigate.ts";
import { REFERENCES_FALLBACK } from "../src/plan-validate.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(condition: boolean, message: string) {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const validCall = {
  name: "report_plan_item",
  arguments: { kind: "edge-case", text: "delivered", angle: "a" },
};
const invalidCall = {
  name: "report_plan_item",
  arguments: { kind: "not-a-kind", text: "refused", angle: "a" },
};
const base: DispatchResult = {
  role: "explore",
  ok: true,
  text: "prose",
  toolUses: [],
  ms: 1,
  exitCode: 0,
};
const result = (patch: Partial<DispatchResult> = {}): DispatchResult => ({ ...base, ...patch });

// A kill is checked before delivery, even when the retained segment has an item.
{
  const finding = findingFromDispatch(
    "a",
    result({ killCause: "timeout", toolUses: [validCall] }),
  );
  assert(finding.ok === false, "a killed angle is not ok even with a retained item");
  assert(finding.failure === PLAN_KILLED_FAILURE, "a killed angle keeps its kill failure");
  assert(finding.delivered === undefined, "a killed angle has no degraded delivery marker");
}

// Transport/provider failures are not the child-reporting degraded shape.
{
  const provider = findingFromDispatch("provider", result({
    errorStop: { reason: "error" },
    toolUses: [invalidCall],
  }));
  const transport = findingFromDispatch("transport", result({
    ok: false,
    exitCode: 1,
    toolUses: [validCall],
  }));
  assert(provider.failure === "provider error mid-stream", "provider failure wording is retained");
  assert(provider.delivered === undefined, "provider failure is not marked degraded");
  assert(transport.delivered === undefined, "dispatch failure is not marked degraded");
  assert(
    degradedRows([provider, transport]).length === 0,
    "provider and dispatch failures do not enter the degraded-angle report channel",
  );
}

// The preflight reporter-missing literal is not a child degraded verdict either.
{
  const finding: AngleFindings = {
    name: "preflight",
    ok: false,
    text: "",
    toolUses: [],
    delivered: false,
    failure: "reporter extension missing: /tmp/plan-reporter.ts — run pi update --extensions",
  };
  assert(degradedRows([finding]).length === 0, "preflight reporter-missing stays out of degraded rows");
}

// Cache replay can recover the figures stored on the finding itself.
{
  const finding: AngleFindings = {
    name: "cached-degraded",
    ok: false,
    text: "prose",
    toolUses: [],
    failure: PLAN_DEGRADED_FAILURE,
    delivered: false,
    usage: { turns: 4, toolCalls: 2, cost: 0.25 },
  };
  const disclosure = planAngleDisclosure(
    { degradedAngles: [{ name: "cached-degraded", detail: "stored detail", turns: 4 }] },
    [finding],
    [],
  );
  assert(
    disclosure.degradedAngles?.[0]?.turns === 4 &&
      disclosure.degradedAngles[0].toolCalls === 2 &&
      disclosure.degradedAngles[0].cost === 0.25 &&
      disclosure.degradedAngles[0].detail === "stored detail",
    "cache replay merges stored detail with usage figures carried by the finding",
  );
}

// NEVER CLAIM is a separate disclosure channel, not a degraded verdict.
{
  const finding: AngleFindings = {
    name: "filtered-after-delivery",
    ok: true,
    text: "prose",
    toolUses: [],
  };
  const disclosure = planAngleDisclosure({}, [finding], [
    'NEVER CLAIM filter dropped an item from angle "filtered-after-delivery"',
  ]);
  assert(
    disclosure.degradedAngles === undefined && disclosure.failedAngles.length === 0,
    "an angle emptied after delivery is not recorded as degraded or failed",
  );
}

// Reporter preflight is a dispatch failure, not a degraded child report.
{
  let dispatched = 0;
  const dispatch = (async () => {
    dispatched += 1;
    return result();
  }) as never;
  const res = await runInvestigation(dispatch, {} as never, {
    type: "bug",
    descriptor: "reporter preflight delivery shape",
    repoRoot: process.cwd(),
    inv: { memory: [], related: [], errors: [] },
    priorContext: [],
    codeIdentifiers: [],
    statFn: async () => {
      throw new Error("ENOENT");
    },
  });
  assert(dispatched === 0, "reporter preflight does not dispatch an angle");
  assert(
    res.findings.every(
      (f) => f.delivered === undefined && f.failure?.includes("reporter extension missing") === true,
    ),
    "reporter preflight failures have no degraded delivery marker",
  );
}

// A producer degraded marker is a hit; impossible marker shapes and malformed
// counts are misses, while legacy failed-shape markers remain readable.
function entry(finding: Record<string, unknown>): Record<string, unknown> {
  return {
    key: "k",
    createdAt: 1,
    inventory: { memory: [], related: [], errors: [] },
    barrier: { findings: [finding], neverClaimDisclosure: [] },
    gaps: [],
    reviewed: { fileable: true, title: "T", spec: "BODY", priorContext: [] },
  };
}
const degraded = {
  name: "a",
  ok: false,
  text: "prose",
  toolUses: [],
  failure: PLAN_DEGRADED_FAILURE,
  delivered: false as const,
};
{
  assert(isCacheEntry(entry(degraded)) === true, "the producer degraded marker is a cache hit");
  assert(
    isCacheEntry(entry({ ...degraded, failure: "provider error mid-stream" })) === true,
    "a legacy provider marker remains a cache hit without becoming degraded",
  );
  assert(
    isCacheEntry(entry({ ...degraded, toolUses: [{ kind: "edge-case", text: "x", angle: "a" }] })) === true,
    "a legacy item-bearing marker remains a cache hit",
  );
  assert(
    isCacheEntry(entry({
      name: "a",
      ok: false,
      text: "prose",
      toolUses: [],
      delivered: false,
    })) === true,
    "a legacy delivery verdict without a failure string remains a cache hit",
  );
  assert(
    isCacheEntry(entry({
      name: "a",
      ok: false,
      text: "prose",
      toolUses: [],
      failure: PLAN_DEGRADED_FAILURE,
    })) === false,
    "removing the degraded marker is also a cache miss",
  );
}

// The barrier records the pre-filter extraction count, so a later NEVER CLAIM
// filter cannot turn a delivered angle into a degraded one.
{
  const dispatch = ((_pi: unknown, spec: { prompt: string }) => {
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return Promise.resolve(result({ text: "DUPLICATE_RISK: none" }));
    }
    return Promise.resolve(
      result({
        toolUses: [
          {
            ...validCall,
            arguments: { ...validCall.arguments, text: "forbidden item" },
          },
        ],
      }),
    );
  }) as never;
  const res = await runInvestigation(dispatch, {} as never, {
    type: "bug",
    descriptor: "pre-filter delivery count",
    repoRoot: process.cwd(),
    inv: { memory: [], related: [], errors: [] },
    priorContext: [],
    codeIdentifiers: [],
    forbiddenPhrases: ["forbidden"],
    statFn: async () => ({}),
  });
  assert(
    res.findings.every(
      (f) =>
        f.ok &&
        f.toolUses.length === 0 &&
        (f as AngleFindings & { extractedItems?: number }).extractedItems === 1,
    ),
    "the pre-filter item count survives NEVER CLAIM filtering",
  );
  assert(
    res.degradedAngles === undefined && res.neverClaimDisclosure.length > 0,
    "filtered delivery stays out of the degraded channel and keeps its disclosure",
  );
}

// The round-1 reviewer sees the pre-filter count and each delivery state.
{
  const delivered = {
    name: "delivered",
    ok: true,
    text: "prose",
    toolUses: [{ kind: "edge-case", text: "one surviving item", angle: "delivered" }],
    extractedItems: 2,
  } as AngleFindings & { extractedItems: number };
  const degradedFinding = {
    ...degraded,
    name: "degraded",
    usage: { turns: 4, toolCalls: 2 },
  } as AngleFindings;
  const failed = { name: "failed", ok: false, text: "", toolUses: [] } as AngleFindings;
  const prompt = gapGatePrompt("body", [delivered, degradedFinding, failed], []);
  assert(
    prompt.includes("- delivered: ran (2 structured items)") &&
      prompt.includes("- degraded: DEGRADED (0 items, turns=4 toolCalls=2)") &&
      prompt.includes("- failed: skipped/failed"),
    "gapGatePrompt distinguishes delivered, degraded and failed angles",
  );
}

// Degraded prose cannot become a References path dump.
{
  const body = draftSpec(
    "bug",
    "degraded references",
    [
      {
        ...degraded,
        name: "degraded",
        text: "see extension/src/degraded-only.ts",
        extractedItems: 0,
      } as AngleFindings & { extractedItems: number },
    ],
    [],
    [],
    [],
    0,
    { acceptanceCriteria: [], pitfalls: [], outOfScope: [], operatorOutcomes: [] },
    [],
  ).body;
  const references = body.slice(body.indexOf("## References"), body.indexOf("## Test surface"));
  assert(
    references.includes(REFERENCES_FALLBACK) && !references.includes("degraded-only.ts"),
    "an all-degraded References section uses the fallback, not degraded prose",
  );
}

// A non-degraded angle may still supply a prose reference.
{
  const body = draftSpec(
    "bug",
    "mixed references",
    [
      {
        ...degraded,
        name: "degraded",
        text: "see extension/src/degraded-only.ts",
        extractedItems: 0,
      },
      {
        name: "delivered",
        ok: true,
        text: "see extension/src/delivered.ts",
        toolUses: [],
        extractedItems: 1,
      },
    ],
    [],
    [],
    [],
    0,
    { acceptanceCriteria: [], pitfalls: [], outOfScope: [], operatorOutcomes: [] },
    [],
  ).body;
  const references = body.slice(body.indexOf("## References"), body.indexOf("## Test surface"));
  assert(
    references.includes("extension/src/delivered.ts") &&
      !references.includes("degraded-only.ts") &&
      !references.includes(REFERENCES_FALLBACK),
    "References fallback excludes degraded prose but retains delivered prose",
  );
}

// A degraded angle gets one re-ask, and caps-off skips it entirely.
{
  const angles = [{ name: "a", prompt: "investigate" }];
  const finding = { ...degraded, extractedItems: 0 } as AngleFindings & {
    extractedItems: number;
  };
  let calls = 0;
  const dispatch = (async () => {
    calls += 1;
    return result({ toolUses: [validCall] });
  }) as never;
  const args = {
    dispatch,
    pi: {} as never,
    repoRoot: process.cwd(),
    extraArgs: [],
  };
  const out = await reaskDegradedAngles(angles, [finding, finding], new Map(), args);
  assert(calls === 1 && out.findings[0]?.ok === true, "a degraded angle is re-asked once");
  const previous = process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  process.env.PI_ENSEMBLE_DISPATCH_CAPS = "0";
  try {
    calls = 0;
    await reaskDegradedAngles(angles, [finding], new Map(), args);
    assert(calls === 0, "dispatch caps off skips the degraded re-ask");
  } finally {
    if (previous === undefined) delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
    else process.env.PI_ENSEMBLE_DISPATCH_CAPS = previous;
  }
}

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-acceptance`);
process.exit(exit);
