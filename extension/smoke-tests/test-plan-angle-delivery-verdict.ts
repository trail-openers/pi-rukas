#!/usr/bin/env bun
/**
 * #2703 — the investigation angle's VERDICT keys on what it DELIVERED, and the
 * degraded shape says so in its own words.
 *
 * The barrier used to decide an angle's `ok` from `toolUses.length > 0`, which
 * is the RAW `report_plan_item` call count, so a child that fired reporter
 * calls whose arguments the schema refused rode the dispatch's own `ok` into an
 * `ok: true` finding carrying zero items. The one failure arm that could name
 * that condition (`rawCalls === 0`, "reporter may not have loaded") never ran
 * for it, so the operator read a successful angle with an empty Technical
 * context line.
 *
 * Now: `ok` requires at least one schema-valid item; the arm ladder is
 * dispatch-failed → provider errorStop → reporter-missing (`rawCalls === 0`,
 * byte-identical wording) → degraded (`PLAN_DEGRADED_FAILURE`); and the
 * degraded angle records `delivered: false`, ABSENT on every other shape, so a
 * cached entry written before this group existed stays a hit.
 *
 * Fully offline: `runInvestigation` takes the dispatch stub directly (the
 * `barrier()` fixture of test-plan-duplicate-failclosed.ts), `statFn` is the
 * reporter-preflight seam, and no cache, provider or live spawn is involved.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MechanicalInventory } from "../src/plan-draft.ts";
import { settlePlanCache } from "../src/plan-confirm.ts";
import { proseRefusedHalt } from "../src/plan-driver-final-body.ts";
import { allAnglesFailedHalt, buildPlanResult, haltResult } from "../src/plan-driver-halt.ts";
import { buildFinalPlanResult } from "../src/plan-driver-result.ts";
import { degradedRows } from "../src/plan-degraded.ts";
import { entryFile, readEntryAt, readInvestigationCache } from "../src/plan-investigation-cache.ts";
import { tracePlanRun } from "../src/plan-dropped-artifact.ts";
import { renderPlanResult } from "../src/plan-report.ts";
import type { DispatchResult } from "../src/types.ts";
import {
  PLAN_KILLED_FAILURE,
  angleFailure,
  killedAtDispatchBound,
  type AngleFindings,
} from "../src/plan-findings.ts";
import { noChildStartedResult } from "../src/dispatch-empty-cause.ts";
import {
  PLAN_DEGRADED_FAILURE,
  PLAN_REPORTER_PATH,
  runInvestigation,
} from "../src/plan-investigate.ts";
import { reporterMissingError } from "../src/reporter-preflight.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

process.env.PI_ENSEMBLE_FORGE = "none";

/**
 * The reporter-missing literal the barrier's third arm writes when the child
 * made NO `report_plan_item` call at all. There is no exported constant for it
 * (unlike {@link PLAN_DEGRADED_FAILURE}), and this file is test-only, so the
 * bytes are pinned as a local literal: a rename on either side shows up as a
 * RED row rather than as both sides moving together.
 */
const REPORTER_MISSING =
  "0 report_plan_item calls — reporter may not have loaded (check pi version / --extension)";
// No real origin fetch, no real plan cache: the offline gate's own switches,
// set here too so the file is deterministic run standalone.
process.env.PI_ENSEMBLE_PLAN_CACHE = "0";

const DESC = "the plan angle verdict keys on delivered items in extension/src/plan-investigate.ts";
const INV: MechanicalInventory = { memory: [], related: [], errors: [] };
const okStat = async () => ({});

/** One `report_plan_item` toolUse with the arguments the reporter's schema saw. */
function call(args: Record<string, unknown>): { name: string; arguments: Record<string, unknown> } {
  return { name: "report_plan_item", arguments: args };
}

/** The calls a schema-refusing angle fires: unknown kind, blank text, a non-string text. */
const SCHEMA_INVALID = [
  call({ kind: "not-a-kind", text: "the reporter admitted none of these", angle: "x" }),
  call({ kind: "acceptance-criterion", text: "   ", angle: "x" }),
  call({ kind: "edge-case", text: "", angle: "x" }),
];

/** A non-reporter tool call, to prove `toolUses.length` and the verdict are not one number. */
const READ_CALL = { name: "read", arguments: { path: "extension/src/plan-investigate.ts" } };

const USAGE = {
  input: 100,
  output: 200,
  cacheRead: 5_000,
  cacheWrite: 5,
  cost: 0.42,
  turns: 9,
  toolCalls: 11,
};

/**
 * One barrier run: the duplicate-risk child answers `none`, and every angle
 * child returns the same dispatch result built from `shape`. `anglePatch` is
 * applied to each angle result, so the transport arms (`killCause`,
 * `endedAsDone`, `errorStop`, `ok: false`) are one field each.
 */
async function barrier(
  toolUses: unknown[],
  anglePatch: Record<string, unknown> = {},
): Promise<AngleFindings[]> {
  const dispatch = ((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0, role: "explore", text: "prose" };
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) return Promise.resolve({ ...base });
    return Promise.resolve({ ...base, ...anglePatch, toolUses, usage: USAGE });
  }) as never;
  const res = await runInvestigation(dispatch, {} as never, {
    type: "bug",
    descriptor: DESC,
    repoRoot: process.cwd(),
    inv: INV,
    priorContext: [],
    codeIdentifiers: [],
    statFn: okStat,
  });
  return res.findings;
}

const degraded = (f: AngleFindings | undefined): boolean => f?.failure === PLAN_DEGRADED_FAILURE;

// ------------------------------------- AC1: the degraded verdict and its delivery group

{
  // `{ok: true}`, no errorStop / killCause / endedAsDone, non-reporter calls
  // alongside reporter calls the item schema refuses, and usage on the result.
  const findings = await barrier([READ_CALL, ...SCHEMA_INVALID]);
  assert(findings.length > 0, "the barrier returned a finding for every dispatched angle");
  assert(
    findings.every((f) => f.ok === false),
    `AC1: an angle with zero schema-valid items is ok:false despite the dispatch's own ok (got ${findings
      .map((f) => `${f.name}=${f.ok}`)
      .join(", ")})`,
  );
  assert(
    findings.every((f) => f.failure === PLAN_DEGRADED_FAILURE),
    "AC1: every such angle carries the degraded failure literal",
  );
  assert(
    findings.every((f) => f.delivered === false),
    "AC1: the degraded angle records delivered:false",
  );
  assert(
    findings.every((f) => f.toolUses.length === 0),
    "AC1: the degraded angle carries no structured items",
  );
}

{
  // The degraded literal is the degraded sentence, never the reporter-missing
  // one: raw calls were made, so "the reporter may not have loaded" is false.
  const [f] = await barrier(SCHEMA_INVALID);
  assert(
    degraded(f),
    `AC1: the ladder reaches the degraded arm for schema-invalid calls (got ${String(f?.failure)})`,
  );
  assert(
    f?.failure !== reporterMissingError(PLAN_REPORTER_PATH),
    "AC1: the degraded literal is NOT the reporter-missing error",
  );
  assert(
    !(f?.failure ?? "").includes("reporter may not have loaded"),
    "AC1: the degraded literal does not claim the reporter failed to load",
  );
  assert(
    (f?.failure ?? "").includes("report_plan_item") &&
      (f?.failure ?? "").includes("0 schema-valid items"),
    "AC1: the degraded literal names the reporter tool and the zero it delivered",
  );
}

{
  // The delivery group is the barrier's own writing, not the reporter's: the
  // group appears only where raw reporter calls existed to be refused. The
  // non-reporter call is here so `toolUses.length > 0` cannot be what decided
  // this shape — it is the RAW reporter-call count that separates this angle
  // from the degraded one.
  const proseOnly = await barrier([READ_CALL, READ_CALL]);
  assert(
    proseOnly.every((f) => f.ok === false && f.delivered === undefined),
    "AC1: a prose-only angle (no reporter calls at all) is not given a delivery group",
  );
  assert(
    proseOnly.every((f) => f.failure === REPORTER_MISSING),
    "AC1: that angle keeps the reporter-missing failure (rawCalls 0)",
  );
}

{
  // The invariant the fix must not break: an angle that delivers items is ok
  // and carries no delivery group at all.
  const delivered = await barrier([
    call({ kind: "acceptance-criterion", text: "the verdict keys on delivered items", angle: "x" }),
    ...SCHEMA_INVALID,
  ]);
  assert(
    delivered.every((f) => f.ok === true && f.failure === undefined),
    "AC1 control: an angle with one valid item and several refused calls is ok:true",
  );
  assert(
    delivered.every((f) => f.delivered === undefined),
    "AC1 control: the delivery marker is written on the degraded shape only",
  );
  assert(
    delivered.every((f) => f.toolUses.length === 1),
    "AC1 control: extraction kept exactly the one schema-valid item",
  );
}

{
  // A legacy synthetic 143 has no pid evidence: it is not a real exit status.
  const killed = await barrier(SCHEMA_INVALID, { ok: false, exitCode: 143 });
  assert(
    killed.every((f) => !degraded(f) && (f.failure ?? "").includes("dispatch failed or timed out")),
    "AC1: an angle killed at the dispatch bound keeps the dispatch-failed wording",
  );
  assert(
    killed.every((f) => (f.failure ?? "").includes("no child started")) &&
      killed.every((f) => !(f.failure ?? "").includes("exit 143")),
    `AC1: an invented exit 143 is reported as no child started, not as a process status (${JSON.stringify(killed.map((f) => f.failure))})`,
  );
}

{
  const emptySuccess = angleFailure(
    { ok: true, exitCode: 0, text: "", toolUses: [], ms: 1 },
    { ok: false, rawCalls: 0, killedAtBound: false },
  );
  assert(
    emptySuccess?.includes("no child started") === true && !emptySuccess.includes("reporter may not"),
    "an empty ok result uses its closed cause instead of reporter-missing",
  );
  const aborted = noChildStartedResult("explore", new Error("aborted"), 0, true);
  const abortFailure = angleFailure(aborted, {
    ok: false,
    rawCalls: 0,
    killedAtBound: killedAtDispatchBound(aborted),
  });
  assert(
    abortFailure?.includes("no child started") === true &&
      !abortFailure.includes("killed at the dispatch bound"),
    "a no-child abort is not rendered as a bound kill",
  );
}

// -------------------------- operator figures and cache disclosure

{
  const base = {
    type: "bug" as const,
    title: "T",
    spec: "S",
    gaps: [],
    priorContext: [],
    filed: false,
  };
  const unknown = renderPlanResult(
    { ...base, degradedAngles: [{ name: "a", detail: "degraded detail" }] },
    true,
  );
  assert(
    unknown.includes("turns=unknown; toolCalls=unknown; cost=unknown"),
    "absent usage figures render as unknown, never zero or omission",
  );
  const zero = renderPlanResult(
    {
      ...base,
      degradedAngles: [{ name: "z", detail: "degraded detail", turns: 0, toolCalls: 0, cost: 0 }],
    },
    true,
  );
  assert(
    zero.includes("turns=0; toolCalls=0; cost=$0.0000"),
    "present zero figures remain zero rather than becoming unknown",
  );
}

{
  const emptied: AngleFindings = { name: "a", ok: true, text: "", toolUses: [] };
  const rows = degradedRows([emptied], undefined, [
    'NEVER CLAIM filter dropped 1 item(s) from angle "a": matched the operator\'s phrase 1.',
  ]);
  assert(
    rows.length === 1 && rows[0]?.detail.includes("NEVER CLAIM") === true,
    "NEVER CLAIM-empty angle is disclosed separately",
  );
  assert(rows[0]?.detail !== PLAN_DEGRADED_FAILURE, "NEVER CLAIM-empty angle is not mislabelled as never delivered");
}

{
  const previousDebug = process.env.PI_ENSEMBLE_DEBUG;
  const previousWrite = process.stderr.write;
  let captured = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    captured += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  process.env.PI_ENSEMBLE_DEBUG = "1";
  try {
    tracePlanRun({
      type: "bug",
      findings: [
        {
          name: "degraded",
          ok: false,
          text: "",
          toolUses: [],
          failure: PLAN_DEGRADED_FAILURE,
          delivered: false,
        },
        {
          name: "delivered",
          ok: true,
          text: "prose",
          toolUses: [{ kind: "edge-case", text: "delivered", angle: "delivered" }],
        },
      ],
      gaps: [],
      dryRun: true,
    });
  } finally {
    process.stderr.write = previousWrite;
    if (previousDebug === undefined) delete process.env.PI_ENSEMBLE_DEBUG;
    else process.env.PI_ENSEMBLE_DEBUG = previousDebug;
  }
  assert(
    captured.includes("structured=1 degraded=1"),
    "trace distinguishes a degraded angle from a contributing one",
  );
}

{
  const legacy: AngleFindings = {
    name: "legacy-degraded",
    ok: false,
    text: "",
    toolUses: [],
    delivered: false,
  };
  const rows = degradedRows([legacy]);
  assert(
    rows.length === 1 && rows[0]?.detail === "failed",
    "a cached delivered:false marker without a failure string is still disclosed",
  );
}

{
  const degradedAngles = [{ name: "a", detail: "degraded detail", turns: 2 }];
  const fields = {
    type: "bug" as const,
    title: "T",
    spec: "S",
    gaps: [],
    priorContext: [],
    timings: [],
    degradedAngles,
  };
  assert(
    buildPlanResult(fields).degradedAngles?.[0]?.name === "a",
    "buildPlanResult carries degradedAngles",
  );
  assert(
    haltResult({ ...fields, failure: { reason: "draft-invalid", detail: "no" } })
      .degradedAngles?.[0]?.detail === "degraded detail",
    "haltResult carries degradedAngles",
  );
  assert(
    buildFinalPlanResult({ ...fields, asDryRun: true }).degradedAngles?.[0]?.turns === 2,
    "buildFinalPlanResult carries degradedAngles and usage",
  );
}

{
  const result = proseRefusedHalt("bad prose", "bug", "T", [], [], {
    failedAngles: [{ name: "a", detail: "failed" }],
    degradedAngles: [{ name: "a", detail: "degraded" }],
  });
  assert(
    result.failedAngles?.[0]?.name === "a" && result.degradedAngles?.[0]?.name === "a",
    "prose-refusal halt carries both angle disclosure channels",
  );
}

{
  const provider = await barrier(SCHEMA_INVALID, { errorStop: { reason: "error" } });
  const rows = degradedRows(provider);
  assert(
    rows.length === provider.length &&
      rows.every((row) => row.detail === "provider error mid-stream"),
    "every delivered:false verdict is disclosed with its original failure detail",
  );
}

{
  const valid = call({
    kind: "acceptance-criterion",
    text: "delivered before the transport failed",
    angle: "x",
  });
  const findings = await barrier([valid], { ok: false, exitCode: 1 });
  assert(
    findings.every((f) => !f.ok && f.delivered === false),
    "a failed dispatch with valid items remains non-delivered at the barrier",
  );
  const halt = allAnglesFailedHalt({
    type: "bug",
    descriptor: DESC,
    findings,
    priorContext: [],
    failedAngles: findings.map((f) => ({ name: f.name, detail: f.failure ?? "failed" })),
    timings: () => [],
  });
  assert(
    halt?.filingFailure?.reason === "skipped-all-angles-failed",
    "failed dispatches cannot rescue an all-angles run with valid items",
  );
}

{
  const emptied: AngleFindings = {
    name: "killed-after-delivery",
    ok: false,
    text: "",
    toolUses: [],
    failure: PLAN_KILLED_FAILURE,
  };
  const rows = degradedRows([emptied], undefined, [
    'NEVER CLAIM filter dropped an item from angle "killed-after-delivery"',
  ]);
  assert(
    rows.length === 1 && rows[0]?.detail.includes("NEVER CLAIM") === true,
    "a non-ok delivered absence emptied by NEVER CLAIM is still disclosed",
  );
}

{
  const findings = await barrier(SCHEMA_INVALID);
  const results = new Map(
    findings.map((f) => [f.name, { usage: USAGE } as DispatchResult]),
  );
  const degradedAngles = degradedRows(findings, results);
  const cacheDir = await mkdtemp(join(tmpdir(), "plan-degraded-cache-"));
  const inputs = { descriptor: DESC, type: "bug" as const, keySha: "a".repeat(40) };
  const barrierResult = {
    duplicateCheck: "ran" as const,
    findings,
    degradedAngles,
    neverClaimDisclosure: [],
  };
  try {
    await settlePlanCache({ keySha: inputs.keySha, cacheDir }, inputs, {
      dryRun: true,
      inventory: INV,
      barrier: barrierResult,
      gaps: [],
      title: "T",
      spec: "BODY",
      priorContext: [],
      degradedAngles,
    });
    const entry = await readEntryAt(entryFile(cacheDir, inputs));
    const reused = await readInvestigationCache(cacheDir, inputs);
    assert(
      entry?.reviewed.degradedAngles?.[0]?.turns === 9 &&
        entry.reviewed.degradedAngles[0].toolCalls === 11 &&
        entry.reviewed.degradedAngles[0].cost === 0.42,
      "settlePlanCache persists degraded usage on the reviewed dry run",
    );
    assert(
      reused?.cached.reviewed.degradedAngles?.[0]?.name === findings[0]?.name,
      "cache replay carries the degraded angle disclosure",
    );
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
}

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-verdict`);
process.exit(exit);
