#!/usr/bin/env bun
/**
 * #2703 AC3 — reporter-missing still PRECEDES degraded, and an all-degraded
 * run does not borrow the preflight's honest text.
 *
 * Two literals, two diagnoses, and the pipeline's halt text keys on the exact
 * bytes of the second one:
 *
 *   - `reporterMissingError(PLAN_REPORTER_PATH)` — the #893 PRE-SPAWN stat
 *     failure. Nothing was dispatched, so `allAnglesFailedSpec` renders "No
 *     angles were dispatched" rather than the dispatched-angles sentence.
 *   - the barrier's zero-raw-calls arm — the child ran, made no
 *     `report_plan_item` call, and the operator is told to check the reporter
 *     registration. Byte-identical to what it was before #2703, because
 *     `allAnglesFailedSpec` compares it EXACTLY and the preflight suite
 *     (`test-plan-preflight.ts`) compares it exactly too.
 *   - `PLAN_DEGRADED_FAILURE` — the new arm: calls were made, none admitted.
 *
 * The risk #2703 introduced is the second and third collapsing onto one string
 * (both are "zero items"), which would either accuse a degraded run of never
 * having dispatched, or accuse a broken install of being a dumb child. This
 * file pins the ladder order at the barrier and both branches of the `every()`
 * comparison in `allAnglesFailedSpec`.
 */

import type { MechanicalInventory } from "../src/plan-draft.ts";
import { allAnglesFailedSpec } from "../src/plan-driver-halt.ts";
import { PLAN_KILLED_FAILURE } from "../src/plan-findings.ts";
import type { AngleFindings } from "../src/plan-findings.ts";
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
process.env.PI_ENSEMBLE_PLAN_CACHE = "0";

const DESC = "the plan angle failure ladder keeps reporter-missing ahead of degraded";
const INV: MechanicalInventory = { memory: [], related: [], errors: [] };

/**
 * The zero-raw-calls literal, pinned as bytes rather than imported: there is
 * no exported constant for it, so an accidental edit to the barrier's arm is a
 * RED row here instead of both sides moving together.
 */
const REPORTER_MISSING =
  "0 report_plan_item calls — reporter may not have loaded (check pi version / --extension)";

/** The preflight constant the halt builder compares findings against. */
const PREFLIGHT = reporterMissingError(PLAN_REPORTER_PATH);

/** One barrier run; every angle child returns `angleResult`. */
async function barrier(
  toolUses: unknown[],
  anglePatch: Record<string, unknown> = {},
): Promise<AngleFindings[]> {
  const dispatch = ((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0, role: "explore", text: "prose" };
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) return Promise.resolve({ ...base });
    return Promise.resolve({ ...base, ...anglePatch, toolUses });
  }) as never;
  const res = await runInvestigation(dispatch, {} as never, {
    type: "bug",
    descriptor: DESC,
    repoRoot: process.cwd(),
    inv: INV,
    priorContext: [],
    codeIdentifiers: [],
    statFn: async () => ({}),
  });
  return res.findings;
}

const DEGRADED_CALLS = [
  { name: "report_plan_item", arguments: { kind: "nope", text: "refused", angle: "x" } },
  { name: "report_plan_item", arguments: { kind: "edge-case", text: " ", angle: "x" } },
];
const NON_REPORTER_CALLS = [
  { name: "read", arguments: { path: "extension/src/plan-investigate.ts" } },
  { name: "bash", arguments: { command: "ls" } },
];

// ------------------------- the zero-raw-calls literal is byte-identical

{
  const fs = await barrier(NON_REPORTER_CALLS);
  assert(fs.length > 0, "the barrier dispatched the bug type's angles");
  assert(
    fs.every((f) => f.failure === REPORTER_MISSING),
    `AC3: rawCalls === 0 keeps the pre-#2703 reporter-missing bytes exactly (got ${String(
      fs[0]?.failure,
    )})`,
  );
  assert(
    fs.every((f) => f.failure !== PLAN_DEGRADED_FAILURE),
    "AC3: the reporter-missing arm runs BEFORE the degraded arm",
  );
  assert(
    fs.every((f) => f.delivered === undefined),
    "AC3: the reporter-missing shape carries no delivery marker (an old cache entry stays a hit)",
  );
}

{
  // The two zero-item shapes never collide: same `ok: false`, same empty
  // `toolUses`, different diagnosis. This is the comparison `allAnglesFailedSpec`
  // makes, so it is asserted as inequality of the exact strings, not of prefixes.
  const missing = await barrier(NON_REPORTER_CALLS);
  const degraded = await barrier(DEGRADED_CALLS);
  assert(
    missing[0]?.failure !== degraded[0]?.failure,
    `AC3: the zero-item shapes are two literals, not one (${String(missing[0]?.failure)} / ${String(
      degraded[0]?.failure,
    )})`,
  );
  assert(
    degraded.every((f) => f.failure === PLAN_DEGRADED_FAILURE),
    "AC3: the calls-were-made shape is the degraded one",
  );
}

// ------------------- allAnglesFailedSpec: the every() over the preflight error

{
  const names = "reproduction-surface, affected-code, test-surface";

  // (a) The preflight path — every angle carries the NAMED error, so the honest
  // "nothing was dispatched" text renders. Unchanged by #2703.
  const preflight = allAnglesFailedSpec(names, [finding(PREFLIGHT), finding(PREFLIGHT)]);
  assert(
    preflight.includes("No angles were dispatched") && preflight.includes(PREFLIGHT),
    "AC3: every() over the preflight error still yields the preflight text",
  );
  assert(
    !preflight.includes("Dispatched angles:"),
    "AC3: the preflight text does not claim angles were dispatched",
  );

  // (b) All-degraded must NOT satisfy that every(): the angles WERE dispatched
  // and their calls were refused, so the preflight sentence would be a lie.
  const allDegraded = allAnglesFailedSpec(names, [
    finding(PLAN_DEGRADED_FAILURE),
    finding(PLAN_DEGRADED_FAILURE),
  ]);
  assert(
    allDegraded.includes("Dispatched angles:") && allDegraded.includes(names),
    "AC3: an all-degraded run gets the generic dispatched-angles text, not the preflight text",
  );
  assert(
    !allDegraded.includes("No angles were dispatched"),
    "AC3: an all-degraded run is never described as never-dispatched",
  );
  assert(
    allDegraded.includes("schema-invalid calls only"),
    "AC3: the generic text names the schema-invalid calls as the cause",
  );

  // (c) The barrier's own zero-raw-calls literal does not satisfy the every()
  // either — it is the child's report of what it did, not the preflight's
  // report of what was missing.
  const allMissing = allAnglesFailedSpec(names, [
    finding(REPORTER_MISSING),
    finding(REPORTER_MISSING),
  ]);
  assert(
    allMissing.includes("Dispatched angles:"),
    "AC3: the barrier's zero-raw-calls literal does not satisfy the preflight every()",
  );

  // (d) A mixed run is not a preflight failure either: every() is over ALL of
  // them, so one degraded angle among reporter-missing angles is dispatched text.
  const mixed = allAnglesFailedSpec(names, [finding(PREFLIGHT), finding(PLAN_DEGRADED_FAILURE)]);
  assert(
    mixed.includes("Dispatched angles:"),
    "AC3: one non-preflight angle defeats the every() — a mixed run is dispatched text",
  );
}

// ------------------- the ladder's cross-module string contract

/** One hand-built finding carrying `failure`, for the halt builder's branches. */
function finding(failure: string): AngleFindings {
  return { name: "affected-code", ok: false, text: "", toolUses: [], failure };
}

{
  // The barrier's reporter-missing arm and the halt builder's comparison are TWO
  // spellings of ONE contract: `angleFailure` writes an inline literal in
  // plan-findings.ts, and `allAnglesFailedSpec` chooses the preflight text by
  // comparing findings against `reporterMissingError(PLAN_REPORTER_PATH)`. The
  // barrier's own arm never equals that builder's output — if it ever did, a
  // degraded run would be described as never dispatched — and that inequality is
  // what keeps the two spellings from silently drifting together. Asserted
  // through the source: the barrier produces the arm, the builder owns its own
  // bytes, and no production code has to import the preflight module to stay
  // honest. The kill literal has no such partner: it is one constant in
  // plan-findings.ts read only by the render sites, so it is pinned against the
  // other three rather than to a second spelling of it.
  assert(
    PREFLIGHT !== REPORTER_MISSING,
    "AC3: the barrier's arm and the halt builder's literal are two distinct spellings, not one string",
  );
  assert(
    !allAnglesFailedSpec("a, b", [finding(REPORTER_MISSING), finding(REPORTER_MISSING)]).includes(
      "No angles were dispatched",
    ),
    "AC3: the child's own reporter-missing arm never satisfies the halt builder's every()",
  );
  assert(
    allAnglesFailedSpec("a, b", [finding(PREFLIGHT), finding(PREFLIGHT)]).includes(
      "No angles were dispatched",
    ),
    "AC3: the halt builder still recognises its own reporterMissingError bytes",
  );
  // The kill literal has no second spelling to derive from — it is one constant
  // in plan-findings.ts that the ladder alone writes — so its contract is pinned
  // two ways: against the other literals it must never be confused with, and
  // against the arm's own wording, so an edit that renames the constant or
  // re-words it cannot move both sides of the claim together. Compared through
  // `string` locals: all four are distinct literal types, so the pairwise `!==`
  // the compiler sees is a literal-vs-literal comparison it (correctly) calls
  // always-true — widening the operands to `string` keeps the claim what it is,
  // a runtime check that the bytes of these four constants never collide.
  const killedStr: string = PLAN_KILLED_FAILURE;
  const missingStr: string = REPORTER_MISSING;
  const degradedStr: string = PLAN_DEGRADED_FAILURE;
  const preflightStr: string = PREFLIGHT;
  assert(
    killedStr !== missingStr &&
      killedStr !== degradedStr &&
      killedStr !== preflightStr &&
      missingStr !== degradedStr &&
      missingStr !== preflightStr &&
      degradedStr !== preflightStr,
    "AC3: the four literals the ladder can write are four distinct strings, no two alike",
  );
  // The kill arm is the one arm whose bytes reach the operator through the halt
  // detail too, so a drift here is invisible in the ladder's own tests: they
  // compare against the constant. Pin the constant to the sentence it must
  // render, naming the bound and the reason the zero count is not a judgement.
  const killed = await barrier(NON_REPORTER_CALLS, { killCause: "timeout", exitCode: 143 });
  assert(
    killed.length > 0 && killed.every((f) => f.failure === PLAN_KILLED_FAILURE),
    `AC3: the kill arm renders PLAN_KILLED_FAILURE byte-for-byte (got ${String(killed[0]?.failure)})`,
  );
  assert(
    killedStr.includes("killed at the dispatch bound") &&
      killedStr.includes("zero items reflect the kill"),
    "AC3: the kill literal still names the bound and the reason its zero is not a delivery judgement",
  );
}

// ------------------- a kill still outranks the zero-raw-calls arm

{
  // The ladder's transport arms sit above the zero-calls arm, and #2703 added
  // its arm at the END without disturbing that: with zero raw calls AND
  // `ok: false`, the operator sees the exit code rather than being told the
  // reporter failed to load when the dispatch itself did not succeed.
  const fs = await barrier(NON_REPORTER_CALLS, { ok: false, exitCode: 143 });
  assert(
    fs.every((f) => (f.failure ?? "").startsWith("dispatch failed or timed out")),
    `AC3: a failed dispatch keeps the transport wording over the reporter-missing arm (got ${String(
      fs[0]?.failure,
    )})`,
  );
  assert(
    fs.every((f) => f.failure !== REPORTER_MISSING),
    "AC3: a failed dispatch is never reported as a reporter that failed to load",
  );
}

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-reporter-missing`);
process.exit(exit);
