#!/usr/bin/env bun
/**
 * #2703 AC6 — one degraded angle among several does not halt the run; an
 * ALL-degraded run does, with the dispatched-angles text rather than the
 * preflight text.
 *
 * The aggregate guard (`allAnglesFailedHalt`) is the operator's only signal that
 * a plan filed nothing because the investigation produced nothing, and it keys
 * on the delivered count (`toolUses.length > 0` across angles). #2703 made the
 * degraded shape reach that guard for the first time: before the fix an angle
 * whose reporter calls were all schema-refused carried `ok: true` with zero
 * items, so the guard saw one "successful" angle per broken child and drafted a
 * spec of fallback placeholders.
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
 * Fully offline: the dispatch seam is stubbed, vipune and the forge are stubbed,
 * and the investigation cache is off, so no entry is read or written.
 */

import type { MechanicalInventory } from "../src/plan-draft.ts";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { PLAN_DEGRADED_FAILURE, PLAN_REPORTER_PATH } from "../src/plan-investigate.ts";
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

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-all-angles`);
process.exit(exit);
