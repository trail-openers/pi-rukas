#!/usr/bin/env bun
/**
 * #2703 AC6 — what each NON-DELIVERING shape must (and must not) make the
 * aggregate guard do, decided once by `angleDelivered` and asserted at BOTH the
 * guard (`allAnglesFailedHalt`) and the halt builder (`allAnglesFailedSpec`), so
 * a change that makes one shape deliver content it never produced — or silently
 * drops a run that must halt — fails on both sides of the seam rather than on
 * one.
 *
 * The four shapes are the degraded angle (schema-refused calls), the
 * reporter-missing angle (`rawCalls === 0`, whose marker stays ABSENT by design
 * because a marker beside `ok: true` is a cache MISS), a child killed at a bound
 * (its zero is the kill's artefact, not an observation about delivery), and an ok
 * angle the post-filter emptied (DELIVERED). The wording choice belongs to the
 * barrier's own bytes, not to the marker: the pre-spawn stat failure carries the
 * named `reporterMissingError` and reaches "No angles were dispatched", while the
 * barrier's child-level arm reaches the dispatched-angles text. That inequality
 * is pinned here on the bytes the BARRIER wrote, because nothing else keeps the
 * two wording branches apart.
 *
 * The pipeline-level half (mixed / all-degraded / post-filter) lives in
 * `test-plan-angle-delivery-all-angles.ts`; the kill precedence rows in
 * `test-plan-angle-delivery-all-angles-precedence.ts`. All three run in the
 * offline loop and each also runs standalone.
 *
 * Fully offline. The dispatch seam is stubbed here, and this file declares its
 * own offline guard (`PI_ENSEMBLE_PLAN_CACHE=0`, `PI_ENSEMBLE_FORGE=none`, live
 * spawn forbidden) rather than relying on the verify-loop to set them, so the
 * claim holds when the file is run standalone as well as under the loop. The
 * barrier path reaches neither the cache, the forge, nor vipune for this input,
 * so no entry is read or written either way.
 */

import { allAnglesFailedHalt, allAnglesFailedSpec } from "../src/plan-driver-halt.ts";
import { PLAN_KILLED_FAILURE } from "../src/plan-findings.ts";
import type { AngleFindings } from "../src/plan-findings.ts";
import { PLAN_DEGRADED_FAILURE, PLAN_REPORTER_PATH } from "../src/plan-investigate.ts";
import { reporterMissingError } from "../src/reporter-preflight.ts";
import { DESC, NON_REPORTER_CALLS, barrier } from "./plan-angle-delivery-pipeline-fixture.ts";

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

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-angle-delivery-all-angles-shapes`);
process.exit(exit);
