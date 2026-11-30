#!/usr/bin/env bun
/**
 * #2703 AC6 — the kill shape's precedence at the bound, observed at the REAL
 * barrier. This half exists because a killed child with zero reporter calls
 * (`rawCalls === 0`) has no failure-literal partner in
 * `allAnglesFailedSpec`'s preflight `every()`: the kill gate is the only thing
 * separating its wording from the reporter-missing arm, and its precedence over
 * the neighbouring `errorStop` / `ok:false` arms has to be asserted with BOTH
 * fields set, or an arm swap rewords the operator's diagnosis in silence.
 *
 * The INV: for a child killed at a bound, `delivered` is absent and the wording
 * is the kill literal. The provider arm sits ABOVE the kill arm, so a child the
 * provider terminated mid-stream keeps `errorStop` — the more specific diagnosis,
 * whose remedy is a provider retry, not a longer bound. `ok:false` outranks
 * `killCause`, because the exit code is the fact the operator can check.
 *
 * The pipeline-level half (mixed / all-degraded / post-filter) lives in
 * `test-plan-angle-delivery-all-angles.ts`; the guard-and-builder shape rows in
 * `test-plan-angle-delivery-all-angles-shapes.ts`. All three run in the offline
 * loop and each also runs standalone.
 *
 * Fully offline: the dispatch seam is stubbed, vipune and the forge are stubbed,
 * and the investigation cache is off, so no entry is read or written.
 */

import { allAnglesFailedSpec } from "../src/plan-driver-halt.ts";
import { PLAN_KILLED_FAILURE } from "../src/plan-findings.ts";
import type { AngleFindings } from "../src/plan-findings.ts";
import { PLAN_DEGRADED_FAILURE } from "../src/plan-investigate.ts";
import { NON_REPORTER_CALLS, barrier } from "./plan-angle-delivery-pipeline-fixture.ts";

// Declared here rather than inherited from the verify-loop, so this file's
// offline claim holds when it is run standalone.
process.env.PI_ENSEMBLE_FORGE = "none";
process.env.PI_ENSEMBLE_PLAN_CACHE = "0";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exit = 1;
  }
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

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-all-angles-precedence`);
process.exit(exit);
