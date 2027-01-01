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

import type { MechanicalInventory } from "../src/plan-draft.ts";
import { angleFailure, type AngleFindings } from "../src/plan-findings.ts";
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

const USAGE = { input: 100, output: 200, cacheRead: 5_000, cacheWrite: 5, cost: 0.42, turns: 9 };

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
  // A pid-less synthetic exit 143 is a transport failure, not a degraded angle
  // or proof of a real process exit.
  const killed = await barrier(SCHEMA_INVALID, { ok: false, exitCode: 143 });
  assert(
    killed.every((f) => !degraded(f) && (f.failure ?? "").includes("dispatch failed or timed out")),
    "AC1: an angle killed at the dispatch bound keeps the dispatch-failed wording",
  );
  assert(
    killed.every(
      (f) =>
        f.failure === "dispatch failed or timed out (process ended without a real exit status)" &&
        !(f.failure ?? "").includes("exit 143"),
    ),
    "AC1: an unrecorded exit 143 is not published as a real process status",
  );
}

{
  const failure = angleFailure(
    {
      ok: false,
      exitCode: 143,
      errorStop: undefined,
      ms: 1000,
      killCause: "child-bound",
    },
    { ok: false, rawCalls: 0, killedAtBound: true },
  );
  assert(
    failure?.includes("killed at the dispatch bound") === true,
    "a slow legacy child-bound result keeps its bound cause",
  );
}

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-verdict`);
process.exit(exit);
