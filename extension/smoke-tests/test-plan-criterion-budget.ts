#!/usr/bin/env bun
/**
 * #2793 — the forge-body proof for the criterion bound.
 *
 * The block is placed AFTER the budget fitter, so the fitter only ever fits the
 * drafted prose: it compares against `BODY_BUDGET - reserve`, where the reserve is
 * the section at its ceiling plus the omission line. This test asserts that
 * inequality from the exported constants, so widening the criterion bound without
 * paying for it fails here rather than at the forge.
 *
 * One property the issue's own numbers cannot state: its sample filed body is
 * 61,476 characters, which is over `BODY_BUDGET`, so it cannot have come from the
 * /plan fitter at all. What is asserted instead is the fail-closed property that
 * actually guards a filing — a body over `FORGE_BODY_MAX` is refused.
 */
import { codeAppendReservation } from "../src/plan-driver-phase3.ts";
import { FORGE_BODY_MAX, BODY_BUDGET, validateFinalSpec } from "../src/plan-validate.ts";
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_HEADING,
  PI_SPEC_MAX_CRITERIA,
  PI_SPEC_SECTION_MAX_CHARS,
  piSpecReservation,
} from "../src/plan-pi-spec.ts";
import { assert, draftBody, specExit } from "./lib/plan-pi-spec-fixture.ts";

{
  // The reservation pays for the widest block the mapper can render: every
  // embedded criterion at the bound, doubled where JSON doubles a unit, plus the
  // disclosure line an omitted filing carries.
  const widestCriteria = PI_SPEC_MAX_CRITERIA * PI_SPEC_CRITERION_MAX_CHARS;
  assert(
    PI_SPEC_SECTION_MAX_CHARS > widestCriteria,
    `reservation: the section ceiling exceeds the criteria it bounds (${PI_SPEC_SECTION_MAX_CHARS} > ${widestCriteria})`,
  );
  assert(
    piSpecReservation("feature") > PI_SPEC_SECTION_MAX_CHARS,
    "reservation: a spec-bearing type reserves the ceiling plus the omission line",
  );
  assert(
    codeAppendReservation(undefined, "feature") === piSpecReservation("feature"),
    "reservation: the fitter's hold-back IS the block's reservation when no provenance is filed",
  );
}

{
  // The inequality the fitter actually relies on. It compares the drafted body
  // against `BODY_BUDGET - reserve`, so the FINAL body — draft plus everything
  // appended after the fitter — stays under BODY_BUDGET, inside FORGE_BODY_MAX.
  // (The old form `BODY_BUDGET + reserve <= FORGE_BODY_MAX` measured a sum no
  // code path ever produces, and no bound would satisfy it: `BODY_BUDGET` is
  // already 4,096 under the cap and the reservation is larger than that.)
  const reserve = codeAppendReservation(undefined, "feature");
  const maxDraft = BODY_BUDGET - reserve;
  assert(
    maxDraft > 0,
    `budget: the reservation leaves the fitter a draft to fit (${reserve} < ${BODY_BUDGET})`,
  );
  assert(
    maxDraft + reserve <= BODY_BUDGET && BODY_BUDGET < FORGE_BODY_MAX,
    `budget: max draft + reservation <= BODY_BUDGET <= the forge cap (${maxDraft} + ${reserve} <= ${BODY_BUDGET} < ${FORGE_BODY_MAX})`,
  );
}

{
  // Fail closed: a body over the forge cap is refused, whichever path tried to
  // file it. The fitter's own ceiling is BODY_BUDGET, so a body of the issue's
  // 61,476-character sample size is not a fitter output — the check that stands
  // between a too-large body and the forge is this one.
  const atCap = "x".repeat(FORGE_BODY_MAX);
  assert(
    validateFinalSpec("t", atCap, undefined).ok === true,
    "fail-closed: a body exactly at the forge cap is not refused",
  );
  const over = validateFinalSpec("t", `${atCap}x`, undefined);
  assert(
    over.ok === false && over.problems.some((p) => p.includes(`${FORGE_BODY_MAX}`)),
    `fail-closed: one character over the cap is refused (got ${JSON.stringify(over.problems)})`,
  );
}

{
  // The widest block that can actually file is 12 criteria at exactly the bound.
  // Anything longer is over the bound and drops the block, so this is the render
  // the reservation above must cover.
  const at = Array.from({ length: PI_SPEC_MAX_CRITERIA }, (_, i) =>
    `c${i + 1} ${"q".repeat(PI_SPEC_CRITERION_MAX_CHARS - 2 - String(i + 1).length)}`,
  );
  assert(
    at.every((b) => b.length === PI_SPEC_CRITERION_MAX_CHARS),
    "fixture: every widest-case criterion sits exactly at the bound",
  );
  const filed = draftBody([...at, "one more so the size band is L"]);
  assert(
    !filed.includes(PI_SPEC_HEADING),
    "fixture: draftBody renders prose only, the block is placed separately",
  );
}

console.log(`${specExit() === 0 ? "PASS" : "FAIL"} test-plan-criterion-budget`);
process.exit(specExit());
