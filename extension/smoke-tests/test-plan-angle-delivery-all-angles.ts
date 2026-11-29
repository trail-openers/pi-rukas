#!/usr/bin/env bun
/**
 * #2703 AC6 — one degraded angle among several does not halt the run; an
 * ALL-degraded run does, with the dispatched-angles text rather than the
 * preflight text.
 *
 * The aggregate guard (`allAnglesFailedHalt`) is the operator's only signal that
 * a plan filed nothing because the investigation produced nothing, and it decides
 * on the barrier's DELIVERY record (`delivered`), not on the post-filter
 * `toolUses` arrays. #2703 made the degraded shape reach that guard for the
 * first time: before the fix an angle whose reporter calls were all schema-
 * refused carried `ok: true` with zero items, so the guard saw one "successful"
 * angle per broken child and drafted a spec of fallback placeholders.
 *
 * Two things must therefore stay true through the REAL pipeline:
 *
 *   - a degraded angle beside an angle that delivered does NOT halt — the run
 *     still drafts, still discloses the degraded angle in `failedAngles`, and
 *     the Technical context line says the surface is unverified;
 *   - an all-degraded run halts with `skipped-all-angles-failed` and the
 *     generic dispatched-angles spec, NOT the preflight's "No angles were
 *     dispatched" text — the children ran, and the preflight text would send
 *     the operator to `./install.sh` for a fault in the child.
 *
 * The two directions of the delivery-record choice are pinned here too: an angle
 * that DELIVERED items which the operator's NEVER CLAIM block then emptied still
 * reads as delivered, so it must NOT halt (the investigation produced content and
 * the operator removed it — not the no-content condition the halt names), while
 * an angle the barrier itself judged non-delivering counts as a failure. The kill
 * rows are the shape the delivery record must NOT claim: a killed child with zero
 * reporter calls (`rawCalls === 0`) has no failure-literal partner in
 * `allAnglesFailedSpec`'s preflight `every()`, so the kill gate is the only thing
 * separating its wording from the reporter-missing arm — and its precedence over
 * the neighbouring `errorStop` / `ok:false` arms is asserted with both set.
 *
 * Fully offline: the dispatch seam is stubbed, vipune and the forge are stubbed,
 * and the investigation cache is off, so no entry is read or written.
 */

import type { MechanicalInventory } from "../src/plan-draft.ts";
import { allAnglesFailedHalt, allAnglesFailedSpec } from "../src/plan-driver-halt.ts";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import type { AngleFindings } from "../src/plan-findings.ts";
import { PLAN_KILLED_FAILURE } from "../src/plan-findings.ts";
import {
  PLAN_DEGRADED_FAILURE,
  PLAN_REPORTER_PATH,
  runInvestigation,
} from "../src/plan-investigate.ts";
import { reporterMissingError } from "../src/reporter-preflight.ts";
import {
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
} from "./plan-test-stubs.ts";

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
installOfflineVipuneStub();
installForgeStub();
installNoPlanCacheStub();

const DESC =
  "add the angle delivery verdict to the plan pipeline in extension/src/plan-investigate.ts";

/**
 * One barrier run over a hand-written angle shape: every angle child returns
 * `anglePatch` (on top of an ok baseline) with `toolUses`, so the transport arms
 * are one field each and the ladder's verdicts are observed at the barrier
 * rather than hand-built. Used by the W2 wording row and the W5 precedence rows.
 */
async function barrier(
  toolUses: unknown[],
  anglePatch: Record<string, unknown> = {},
): Promise<AngleFindings[]> {
  const dispatch = ((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0, role: "explore", text: "prose" };
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) return Promise.resolve({ ...base });
    return Promise.resolve({ ...base, ...anglePatch, toolUses });
  }) as never;
  const inv: MechanicalInventory = { memory: [], related: [], errors: [] };
  const res = await runInvestigation(dispatch, {} as never, {
    type: "bug",
    descriptor: DESC,
    repoRoot: process.cwd(),
    inv,
    priorContext: [],
    codeIdentifiers: [],
    statFn: async () => ({}),
  });
  return res.findings;
}

/** A non-reporter tool call, so a child can run without ever touching the reporter. */
const NON_REPORTER_CALLS = [
  { name: "read", arguments: { path: "extension/src/plan-investigate.ts" } },
  { name: "bash", arguments: { command: "ls" } },
];

/** Reporter calls whose arguments the item schema refuses: raw calls, zero items. */
const REFUSED = [
  { name: "report_plan_item", arguments: { kind: "not-a-kind", text: "refused", angle: "x" } },
  { name: "report_plan_item", arguments: { kind: "edge-case", text: "  ", angle: "x" } },
];
/** One call the reporter schema admits. */
const VALID = [
  {
    name: "report_plan_item",
    arguments: {
      kind: "acceptance-criterion",
      text: "the degraded angle is disclosed instead of silently counted as success",
      angle: "x",
    },
  },
];
const EDGE = [
  {
    name: "report_plan_item",
    arguments: {
      kind: "edge-case",
      text: "a degraded angle never reaches the filed spec unmarked",
      angle: "x",
    },
  },
];

/** Every angle returns `angleToolUses`; the duplicate-risk and gate children answer normally. */
function installDispatch(angleToolUses: unknown[]): void {
  setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0 };
    if (spec.role === "adversarial-developer") {
      return Promise.resolve({ ...base, role: spec.role, text: "VERDICT: READY" });
    }
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return Promise.resolve({
        ...base,
        role: "explore",
        text: "DUPLICATE_RISK: none — no overlap",
      });
    }
    return Promise.resolve({
      ...base,
      role: "explore",
      text: "prose summary of the angle's reading of the code",
      toolUses: angleToolUses,
      usage: { input: 10, output: 20, cacheRead: 100, cacheWrite: 1, cost: 0.1, turns: 4 },
    });
  }) as never);
}

async function run(): Promise<Awaited<ReturnType<typeof runPlanPipeline>>> {
  return runPlanPipeline({} as never, { descriptor: DESC, dryRun: true }, process.cwd());
}

// ---------------- one degraded angle among several: no halt, and it is disclosed

{
  // The mixed run: per-prompt routing so exactly one angle delivers and the
  // others make only refused calls. A halt here would throw away the work the
  // delivering angle did; silence would file a spec whose degraded surfaces
  // look investigated.
  setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0 };
    if (spec.role === "adversarial-developer") {
      return Promise.resolve({ ...base, role: spec.role, text: "VERDICT: READY" });
    }
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return Promise.resolve({
        ...base,
        role: "explore",
        text: "DUPLICATE_RISK: none — no overlap",
      });
    }
    // The angle name reaches the prompt only in the `INVESTIGATION (angle: X,`
    // header — the shared reporter menu below names every kind to every angle,
    // so routing on a kind word would match all three.
    const delivering = spec.prompt.includes("INVESTIGATION (angle: test-surface,");
    return Promise.resolve({
      ...base,
      role: "explore",
      text: `prose from ${delivering ? "the delivering" : "a degraded"} angle`,
      toolUses: delivering ? [...VALID, ...EDGE] : REFUSED,
      usage: { input: 10, output: 20, cacheRead: 100, cacheWrite: 1, cost: 0.1, turns: 4 },
    });
  }) as never);

  const r = await run();
  assert(
    r.filingFailure?.reason !== "skipped-all-angles-failed",
    `AC6: one degraded angle among several does NOT halt the run (got ${String(
      r.filingFailure?.reason,
    )})`,
  );
  const failed = r.failedAngles ?? [];
  assert(
    failed.length === 2,
    `AC6: both degraded angles are disclosed as failed (got ${failed.length})`,
  );
  assert(
    failed.every((a) => a.detail === PLAN_DEGRADED_FAILURE),
    `AC6: each failed angle's detail is the degraded literal (got ${String(failed[0]?.detail)})`,
  );
  assert(
    !failed.some((a) => a.detail === reporterMissingError(PLAN_REPORTER_PATH)),
    "AC6: a degraded angle is never disclosed as a missing reporter extension",
  );
  assert(
    r.spec.includes(PLAN_DEGRADED_FAILURE) && r.spec.includes("NOT investigated"),
    "AC6: the Technical context line renders the degraded angle as unverified, in its own words",
  );
  assert(
    !r.spec.includes("No angles were dispatched"),
    "AC6: a run that drafted never carries the preflight sentence",
  );
}

// ------------------------------------- an all-degraded run halts, with the honest text

{
  installDispatch(REFUSED);
  const r = await run();
  assert(
    r.filingFailure?.reason === "skipped-all-angles-failed",
    `AC6: an all-degraded run halts with the all-angles-failed reason (got ${String(
      r.filingFailure?.reason,
    )})`,
  );
  assert(r.filed === false, "AC6: an all-degraded run files nothing");
  assert(
    r.spec.includes("Dispatched angles:") && r.spec.includes("schema-invalid calls only"),
    "AC6: the halt carries the generic dispatched-angles text — the children really ran",
  );
  assert(
    !r.spec.includes("No angles were dispatched"),
    "AC6: an all-degraded run does NOT borrow the preflight's never-dispatched text",
  );
  assert(
    (r.failedAngles ?? []).every((a) => a.detail === PLAN_DEGRADED_FAILURE),
    "AC6: every failed angle in the halt names the degraded condition",
  );
  assert(
    (r.filingFailure?.detail ?? "").includes("angles produced zero structured items"),
    "AC6: the filing failure detail counts the angles that delivered nothing",
  );
}

// ---------------------------- the preflight halt still gets the honest text

{
  // The comparison that makes the block above mean something: when the stat
  // seam refuses the reporter path, EVERY angle carries the named error and the
  // preflight text is the right one. Same guard, opposite branch.
  const rejectStat = async () => {
    throw new Error("ENOENT");
  };
  const { setPlanStatFn } = await import("../src/plan-driver.ts");
  let dispatched = 0;
  setPlanDispatch(((_pi: unknown, _spec: { role: string; prompt: string }) => {
    dispatched++;
    return Promise.resolve({
      ok: true,
      role: "explore",
      text: "never reached",
      toolUses: [],
      ms: 1,
      exitCode: 0,
    });
  }) as never);
  setPlanStatFn(rejectStat);
  const r = await run();
  setPlanStatFn(null);
  setPlanDispatch(null);
  assert(dispatched === 0, "preflight control: a rejecting stat dispatches nothing");
  assert(
    r.filingFailure?.reason === "skipped-all-angles-failed",
    "preflight control: the preflight halts with the same reason as the all-degraded run",
  );
  assert(
    r.spec.includes("No angles were dispatched"),
    "preflight control: the preflight run does get the never-dispatched text",
  );
  assert(
    (r.failedAngles ?? []).every((a) => a.detail === reporterMissingError(PLAN_REPORTER_PATH)),
    "preflight control: every angle carries the named reporter error, which is what the every() reads",
  );
}

// ---------------- W2: a post-filter that empties every angle does NOT halt

{
  // Every angle DELIVERS one valid item, and the operator's NEVER CLAIM block
  // names a phrase each item carries — so `applyNeverClaimFilter` leaves every
  // angle with zero items while every angle's delivery record still says it
  // delivered. That is not the no-content condition the halt names: the
  // investigation produced structured content and the operator ruled it out, so
  // the run drafts (and the drop is disclosed). The guard deciding on the
  // post-filter array instead of the barrier's record would halt here.
  const PHRASE = "the phrase the operator ruled out for the delivery guard";
  setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0 };
    if (spec.role === "adversarial-developer") {
      return Promise.resolve({ ...base, role: spec.role, text: "VERDICT: READY" });
    }
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return Promise.resolve({
        ...base,
        role: "explore",
        text: "DUPLICATE_RISK: none — no overlap",
      });
    }
    return Promise.resolve({
      ...base,
      role: "explore",
      text: "prose from an angle that delivered, then was emptied",
      toolUses: [
        {
          name: "report_plan_item",
          arguments: {
            kind: "edge-case",
            text: `an item about ${PHRASE} in the code`,
            angle: "x",
          },
        },
      ],
      usage: { input: 10, output: 20, cacheRead: 100, cacheWrite: 1, cost: 0.1, turns: 4 },
    });
  }) as never);

  const r = await runPlanPipeline(
    {} as never,
    {
      descriptor: DESC,
      dryRun: true,
      context: `NEVER CLAIM:\n- ${PHRASE}\n`,
    },
    process.cwd(),
  );
  setPlanDispatch(null);
  assert(
    r.filingFailure?.reason !== "skipped-all-angles-failed",
    `W2: angles emptied by the NEVER CLAIM filter do NOT halt the run (got ${String(
      r.filingFailure?.reason,
    )})`,
  );
  assert(
    r.spec.includes("## Dropped investigation items") || r.spec.includes("Dropped"),
    "W2: the drop is disclosed in the body rather than silently emptying the run",
  );
}

{
  // The SAME emptied delivery record read off the CACHE. A cached dry run replays
  // `entry.barrier.findings` verbatim (`reused.cached.barrier`, plan-driver.ts),
  // and those are the POST-filter findings — this is the one path where the array
  // is provably emptied while the barrier's own record still says the child
  // delivered, so it is the path where counting `toolUses` instead of the record
  // makes the halt silently stop firing. Every other block here observes a FRESH
  // barrier, where each finding still carries what its child extracted and the
  // two readings cannot diverge. Reuse itself is a confirm-run behaviour, so the
  // replayed array is handed to the guard directly rather than through a second
  // pipeline run — same bytes, same seam, without a forge filing to fake.
  const PHRASE = "the phrase the operator ruled out for the replayed delivery record";
  const emptyDelivered: AngleFindings = {
    name: "affected-code",
    ok: true,
    text: "prose",
    // Post-filter: emptied. Delivery record: the child delivered.
    toolUses: [],
  };
  const halt = allAnglesFailedHalt({
    type: "bug",
    descriptor: DESC,
    findings: [emptyDelivered, { ...emptyDelivered, name: "test-surface" }],
    priorContext: [],
    failedAngles: [],
    dryRun: true,
    timings: () => [],
  });
  assert(
    halt === undefined,
    `W2: a REPLAYED record of delivered-then-emptied angles does not halt — this is the path that counting toolUses silently broke (got ${String(
      halt?.filingFailure?.reason,
    )})`,
  );

  // And the fresh-barrier run through the whole pipeline, same operator block:
  // it drafts rather than halting, with the drop disclosed.
  setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0 };
    if (spec.role === "adversarial-developer") {
      return Promise.resolve({ ...base, role: spec.role, text: "VERDICT: READY" });
    }
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return Promise.resolve({
        ...base,
        role: "explore",
        text: "DUPLICATE_RISK: none — no overlap",
      });
    }
    return Promise.resolve({
      ...base,
      role: "explore",
      text: "prose from an angle that delivered, then was emptied",
      toolUses: [
        {
          name: "report_plan_item",
          arguments: {
            kind: "edge-case",
            text: `an item about ${PHRASE} in the code`,
            angle: "x",
          },
        },
      ],
      usage: { input: 10, output: 20, cacheRead: 100, cacheWrite: 1, cost: 0.1, turns: 4 },
    });
  }) as never);
  const r2 = await runPlanPipeline(
    {} as never,
    { descriptor: DESC, dryRun: true, context: `NEVER CLAIM:\n- ${PHRASE}\n` },
    process.cwd(),
  );
  setPlanDispatch(null);
  assert(
    r2.filingFailure?.reason !== "skipped-all-angles-failed",
    `W2: the fresh run whose items the operator's block emptied does not halt (got ${String(
      r2.filingFailure?.reason,
    )})`,
  );
  assert(
    !r2.spec.includes("No angles were dispatched"),
    "W2: the emptied run never claims nothing was dispatched — the children ran and delivered",
  );
}

{
  // The opposite direction, at the barrier: no angle EVER delivered (the same
  // items, refused by the reporter schema), so every finding carries the
  // delivery marker and the guard halts. Without this row the block above only
  // proves the guard does not fire, which a guard that never fires also passes.
  setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0 };
    if (spec.role === "adversarial-developer") {
      return Promise.resolve({ ...base, role: spec.role, text: "VERDICT: READY" });
    }
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return Promise.resolve({
        ...base,
        role: "explore",
        text: "DUPLICATE_RISK: none — no overlap",
      });
    }
    return Promise.resolve({
      ...base,
      role: "explore",
      text: "prose from an angle that delivered nothing",
      toolUses: REFUSED,
      usage: { input: 10, output: 20, cacheRead: 100, cacheWrite: 1, cost: 0.1, turns: 4 },
    });
  }) as never);
  const r = await runPlanPipeline({} as never, { descriptor: DESC, dryRun: true }, process.cwd());
  setPlanDispatch(null);
  assert(
    r.filingFailure?.reason === "skipped-all-angles-failed",
    `W2 control: an angle set in which none ever delivered DOES halt (got ${String(
      r.filingFailure?.reason,
    )})`,
  );
}

// ---- W2: what each NON-DELIVERING shape must (and must not) make the guard do

{
  // The four shapes, each decided once by `angleDelivered` and asserted here at
  // the guard AND at the halt builder, so a change that makes one shape deliver
  // content it never produced (or silently drops a run that must halt) fails on
  // both sides of the seam rather than on one.
  const names = "prior-art, interfaces-and-contracts, test-surface";
  const find = (f: Partial<AngleFindings>): AngleFindings => ({
    name: "a",
    ok: false,
    text: "",
    toolUses: [],
    ...f,
  });
  const haltFor = (f: AngleFindings) =>
    allAnglesFailedHalt({
      type: "bug",
      descriptor: DESC,
      findings: [f, { ...f, name: "b" }],
      priorContext: [],
      failedAngles: [],
      dryRun: true,
      timings: () => [],
    });

  // degraded: calls made, every one schema-refused. Non-delivering — the guard
  // halts, with the GENERIC dispatched-angles text (the children ran).
  const degradedRow = find({ failure: PLAN_DEGRADED_FAILURE, delivered: false });
  assert(
    haltFor(degradedRow)?.filingFailure?.reason === "skipped-all-angles-failed",
    "W2: an all-degraded run halts",
  );
  assert(
    allAnglesFailedSpec(names, [degradedRow, { ...degradedRow, name: "b" }]).includes(
      "Dispatched angles:",
    ),
    "W2: the all-degraded halt renders the generic dispatched-angles text, not the preflight's",
  );

  // reporter-missing (`rawCalls === 0`): the reporter never loaded, so the child
  // could not have delivered — non-delivering, and the guard halts. The marker
  // stays ABSENT by design (a marker beside `ok: true` is a cache MISS), which is
  // why the guard recognises this shape by the SAME literal the ladder writes
  // rather than by a new field — and that is what leaves the wording choice
  // below unmoved.
  const missingRow = find({
    failure:
      "0 report_plan_item calls — reporter may not have loaded (check pi version / --extension)",
  });
  assert(
    haltFor(missingRow)?.filingFailure?.reason === "skipped-all-angles-failed",
    "W2: an all-reporter-missing angle set halts",
  );
  // The WORDING choice belongs to the barrier's own bytes, not to the marker:
  // the pre-spawn stat failure carries the named `reporterMissingError` and
  // reaches "No angles were dispatched", while the barrier's child-level arm
  // reaches the dispatched-angles text. Pinned through the barrier (the preflight
  // block at the end of this file pins the other branch end-to-end).
  const barrierMissing = await barrier(NON_REPORTER_CALLS);
  assert(
    barrierMissing.every((f) => (f.failure ?? "").startsWith("0 report_plan_item calls")),
    `W2: the barrier's reporter-missing arm is its own bytes (got ${String(
      barrierMissing[0]?.failure,
    )})`,
  );
  assert(
    allAnglesFailedSpec(names, barrierMissing).includes("Dispatched angles:"),
    "W2: the barrier's reporter-missing run renders the dispatched-angles text — the children really ran",
  );
  assert(
    barrierMissing.every((f) => f.delivered === undefined),
    "W2: the reporter-missing shape counts as non-delivering WITHOUT gaining a marker — the cache-hit property holds",
  );
  // Nothing else pins this, and it is the inequality that keeps the two wording
  // branches apart: if the barrier's child-level arm were ever tidied onto
  // `reporterMissingError(PLAN_REPORTER_PATH)`, `allAnglesFailedSpec`'s exact
  // `every()` would start matching findings for children that demonstrably ran,
  // and an all-degraded or all-reporter-missing run would file "No angles were
  // dispatched" — sending the operator to `./install.sh` for a fault in the
  // child. Pinned on the bytes the BARRIER wrote, not on a local copy.
  const barrierBytes = String(barrierMissing[0]?.failure);
  const preflightBytes: string = reporterMissingError(PLAN_REPORTER_PATH);
  assert(
    barrierBytes !== preflightBytes,
    `W2: the barrier's reporter-missing arm never equals the preflight's error (got ${barrierBytes})`,
  );
  assert(
    !allAnglesFailedSpec("a, b", barrierMissing).includes("No angles were dispatched"),
    "W2: so a run of children that ran can never satisfy the preflight every()",
  );

  // Killed at a bound: its zero item count is an artefact of the kill, so it is
  // not an observation about delivery — the guard does not treat it as the
  // no-content condition, and its literal keeps it distinguishable from a child
  // that was simply dumb.
  const killedRow = find({ failure: PLAN_KILLED_FAILURE });
  assert(
    haltFor(killedRow) === undefined,
    "W2: a killed angle is not counted as the no-content condition (its zero is the kill's artefact)",
  );
  assert(
    killedRow.failure !== PLAN_DEGRADED_FAILURE,
    "W2: the kill disclosure stays distinguishable from the degraded one",
  );

  // An ok angle the post-filter emptied: DELIVERED (asserted again in the block
  // above, once through the pipeline and once at the guard).
  assert(
    haltFor({ name: "a", ok: true, text: "", toolUses: [] }) === undefined,
    "W2: an ok angle emptied after delivery does not halt — the operator emptied it",
  );
}

// ------- W5: the kill shape's precedence, asserted with zero reporter calls

{
  // The INV: for a child killed at a bound, `delivered` is absent and the
  // wording is the kill literal. With no reporter call in `toolUses`
  // (`rawCalls === 0`), the only thing separating it from the reporter-missing
  // arm is the kill gate — which the ladder now receives as one computed verdict,
  // not a copy it re-derives.
  async function killBarrier(anglePatch: Record<string, unknown>): Promise<AngleFindings[]> {
    return barrier(NON_REPORTER_CALLS, anglePatch);
  }

  const killed = await killBarrier({ killCause: "timeout", exitCode: 143 });
  assert(
    killed.length > 0 && killed.every((f) => f.failure === PLAN_KILLED_FAILURE),
    `W5: a killed angle with ZERO reporter calls keeps the kill wording, not reporter-missing (got ${String(
      killed[0]?.failure,
    )})`,
  );
  assert(
    killed.every((f) => f.delivered === undefined),
    "W5: a killed angle with zero reporter calls records NO delivery marker",
  );

  // Both fields set, and the ladder's order is decided HERE rather than assumed:
  // the provider arm sits above the kill arm, so `errorStop` survives and the
  // kill literal does not. A child the provider terminated mid-stream is the
  // more specific diagnosis (the bound is what the provider termination caused),
  // and the operator's remedy is a provider retry, not a longer bound. This row
  // is the observed order pinned, so swapping the two arms is a RED row and not
  // a silent rewording.
  const killAndProvider = await killBarrier({
    killCause: "inactivity",
    errorStop: { reason: "error", message: "429 status code" },
  });
  assert(
    killAndProvider.every((f) => f.failure === "provider error mid-stream"),
    `W5: errorStop survives over killCause — the provider arm is the more specific diagnosis (got ${String(
      killAndProvider[0]?.failure,
    )})`,
  );
  assert(
    killAndProvider.every((f) => f.failure !== PLAN_KILLED_FAILURE),
    "W5: a provider-errored angle is not labelled as a kill at the bound",
  );
  assert(
    killAndProvider.every((f) => f.delivered === undefined),
    "W5: a killCause on the result still suppresses the delivery marker even when the provider arm won the wording — one kill gate decides both, so the wording and the marker cannot disagree",
  );

  // W5: the provider-error diagnosis must not rest on one assertion in one file.
  // Three independent checks on the SAME fixture, the third comparing through
  // `allAnglesFailedSpec` — the one site whose `every()` over the preflight
  // literal decides whether an all-provider-error run is described as never
  // dispatched, so a provider string drifting onto either other literal would
  // mislabel the whole run in the operator's halt text.
  assert(
    killAndProvider.every((f) => (f.failure ?? "").includes("provider")),
    "W5 (2/3): the surviving wording names the provider, not the child's reporting",
  );
  const providerHalts = killAndProvider.map((f) =>
    allAnglesFailedSpec("a, b", [f, { ...f, name: "b" }]),
  );
  assert(
    providerHalts.every((s) => s.includes("Dispatched angles:")) &&
      !providerHalts.some((s) => s.includes("No angles were dispatched")),
    "W5 (3/3): the provider shape is never mistaken for the preflight's never-dispatched case by the halt builder",
  );
  assert(
    killAndProvider.every(
      (f) => f.failure !== PLAN_DEGRADED_FAILURE && f.failure !== PLAN_KILLED_FAILURE,
    ),
    "W5 (3/3): the provider shape is neither the degraded nor the kill literal",
  );

  // Both `killCause` and `ok: false` set: the dispatch's own failure survives,
  // because the exit code is the fact the operator can check — `describeOutcome`
  // renders FAILED either way, so the wording must name the exit, not the bound.
  const killAndFail = await killBarrier({ killCause: "timeout", ok: false, exitCode: 1 });
  assert(
    killAndFail.every((f) => (f.failure ?? "").startsWith("dispatch failed or timed out")),
    `W5: ok:false outranks killCause — the exit code is what the operator can check (got ${String(
      killAndFail[0]?.failure,
    )})`,
  );
  assert(
    killAndFail.every((f) => f.failure !== PLAN_KILLED_FAILURE),
    "W5: a failed dispatch is not labelled as a kill at the bound",
  );
}

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-all-angles`);
process.exit(exit);
