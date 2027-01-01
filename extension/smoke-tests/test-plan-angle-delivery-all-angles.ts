#!/usr/bin/env bun
/**
 * #2703 AC6 — the pipeline-level half of the all-angles behaviour: a degraded
 * angle beside a delivering one does not halt, an all-degraded run halts with
 * the dispatched-angles text, and the guard keeps deciding on the barrier's
 * DELIVERY record rather than the post-filter `toolUses` array.
 *
 * The aggregate guard (`allAnglesFailedHalt`) is the operator's only signal that
 * a plan filed nothing because the investigation produced nothing, and it decides
 * on the barrier's DELIVERY record (`delivered`), not on the post-filter
 * `toolUses` arrays. #2703 made the degraded shape reach that guard for the
 * first time: before the fix an angle whose reporter calls were all schema-
 * refused carried `ok: true` with zero items, so the guard saw one "successful"
 * angle per broken child and drafted a spec of fallback placeholders.
 *
 * Three things must therefore stay true through the REAL pipeline:
 *
 *   - a degraded angle beside an angle that delivered does NOT halt — the run
 *     still drafts, still discloses the degraded angle in `failedAngles`, and
 *     the Technical context line says the surface is unverified;
 *   - an all-degraded run halts with `skipped-all-angles-failed` and the
 *     generic dispatched-angles spec, NOT the preflight's "No angles were
 *     dispatched" text — the children ran, and the preflight text would send
 *     the operator to `./pi install` for a fault in the child;
 *   - an angle that DELIVERED items which the operator's NEVER CLAIM block then
 *     emptied still reads as delivered, so it must NOT halt (the investigation
 *     produced content and the operator removed it — not the no-content
 *     condition the halt names), while an angle the barrier itself judged
 *     non-delivering counts as a failure.
 *
 * The sibling suites carry the rest of the record's contract, so the three
 * together are the original suite: `…-all-angles-shapes.ts` asserts each
 * non-delivering SHAPE (degraded, reporter-missing, killed, emptied-after-
 * delivery) at the guard and at the halt builder, and
 * `…-all-angles-precedence.ts` holds the kill rows — the shape the delivery
 * record must NOT claim — with their precedence over the neighbouring
 * `errorStop` / `ok:false` arms. All three run in the offline loop and each also
 * runs standalone.
 *
 * Fully offline: the dispatch seam is stubbed, vipune and the forge are stubbed,
 * and the investigation cache is off, so no entry is read or written.
 */

import { allAnglesFailedHalt } from "../src/plan-driver-halt.ts";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import type { AngleFindings } from "../src/plan-findings.ts";
import { PLAN_DEGRADED_FAILURE, PLAN_REPORTER_PATH } from "../src/plan-investigate.ts";
import { reporterMissingError } from "../src/reporter-preflight.ts";
import {
  DESC,
  EDGE,
  REFUSED,
  VALID,
  installDispatch,
} from "./plan-angle-delivery-pipeline-fixture.ts";
import {
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
} from "./plan-test-stubs.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exit = 1;
  }
}

process.env.PI_ENSEMBLE_FORGE = "none";
process.env.PI_ENSEMBLE_PLAN_CACHE = "0";
installOfflineVipuneStub();
installForgeStub();
installNoPlanCacheStub();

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
    (r.degradedAngles ?? []).length === (r.failedAngles ?? []).length,
    "AC6: the all-degraded halt carries the degraded channel too",
  );
  assert(
    (r.filingFailure?.detail ?? "").includes("angles produced zero structured items"),
    "AC6: the filing failure detail counts the angles that delivered nothing",
  );
  assert(
    (r.childDurations?.length ?? 0) > 0 &&
      r.childDurations?.every((row) => typeof row.durationMs === "number" && row.durationMs >= 0) === true,
    "AC6: all-angles-failed halt retains every earned child row",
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
  assert(
    (r.degradedAngles ?? []).some((a) => a.detail.includes("NEVER CLAIM")),
    "W2: a delivered angle emptied by NEVER CLAIM is disclosed separately",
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

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-all-angles`);
process.exit(exit);
