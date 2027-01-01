#!/usr/bin/env bun
/**
 * The post-fit pi-spec reservation is sized from the drafted criteria. The
 * fitter must still have room for the real placer output, including its
 * omission line, without rendering the block a second time.
 */
import { codeAppendReservation } from "../src/plan-driver-phase3.ts";
import { piSpecReservation } from "../src/plan-pi-spec-reservation.ts";
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_OMISSION_LINE_MAX_CHARS,
  PI_SPEC_SECTION_MAX_CHARS,
  piSpecFromDraft,
  placePiSpecSection,
  renderPiSpecSection,
} from "../src/plan-pi-spec.ts";
import {
  BODY_BUDGET,
  RENDER_BUDGETS,
  fitDraftToBudget,
} from "../src/plan-validate.ts";
import { assert, draftBody, draftBodyWithDescriptor, specExit } from "./lib/plan-pi-spec-fixture.ts";

const legacyReservation = PI_SPEC_SECTION_MAX_CHARS + 2 + PI_SPEC_OMISSION_LINE_MAX_CHARS;

function escapedCriterion(index: number): string {
  const prefix = `c${index}`;
  const rest = PI_SPEC_CRITERION_MAX_CHARS - prefix.length;
  return `${prefix}${'"\\'.repeat(Math.floor(rest / 2))}${rest % 2 ? "x" : ""}`;
}

{
  const body = draftBody(["a", "b", "c"]);
  const reservation = piSpecReservation("feature", body);
  const placed = placePiSpecSection(body, "feature", "d");
  assert(
    reservation < legacyReservation,
    `reservation: a short criteria list does not pay the twelve-criterion ceiling (${reservation} < ${legacyReservation})`,
  );
  assert(
    placed.body.length - body.length <= reservation,
    `reservation: the real placement fits the hold-back (${placed.body.length - body.length} <= ${reservation})`,
  );
  assert(
    reservation === piSpecReservation("feature", body),
    "reservation: the same drafted bytes give the same reservation",
  );
  assert(
    codeAppendReservation(undefined, "feature", undefined, undefined, body) === reservation,
    "reservation: the fitter uses the same criteria-derived hold-back",
  );
}

{
  // Real renders, rather than another copy of the reservation algebra, are the
  // upper-bound check. Include the size-L note and JSON's worst escaping.
  const bodies = [
    draftBody(["a"]),
    draftBody(Array.from({ length: 9 }, (_, i) => `criterion ${i + 1}`)),
    draftBody(Array.from({ length: 14 }, (_, i) => escapedCriterion(i + 1))),
    draftBodyWithDescriptor(
      Array.from({ length: 12 }, (_, i) => escapedCriterion(i + 1)),
      "\\".repeat(200),
    ),
    draftBody(["x".repeat(501)]),
    draftBody(["   "]),
  ];
  for (const body of bodies) {
    const reservation = piSpecReservation("feature", body);
    const placed = placePiSpecSection(body, "feature", "d");
    assert(
      placed.body.length - body.length <= reservation,
      `reservation: placement is covered for a ${body.length}-char draft (${placed.body.length - body.length} <= ${reservation})`,
    );
    assert(
      reservation <= legacyReservation,
      `reservation: deriving from criteria never exceeds the old safe ceiling (${reservation} <= ${legacyReservation})`,
    );
    if (placed.spec !== undefined) {
      const section = renderPiSpecSection(placed.spec);
      assert(
        section.length <= reservation,
        `reservation: the real section render is covered (${section.length} <= ${reservation})`,
      );
      const withOriginal = renderPiSpecSection({
        ...placed.spec,
        original: { id: "x".repeat(64), sha256: "0".repeat(64) },
      });
      assert(
        withOriginal.length <= reservation,
        `reservation: the original-reference ceiling is covered too (${withOriginal.length} <= ${reservation})`,
      );
    }
  }
}

{
  // The reported regression: a 47,500-char draft with three short criteria
  // used to be refused by the constant reservation, but fits the real one.
  const short = draftBody(["a", "b", "c"]);
  const body = `${short}${"x".repeat(47_500 - short.length)}`;
  assert(body.length === 47_500, "fixture: the large draft has the intended width");
  const oldFit = fitDraftToBudget(() => ({ body }), legacyReservation);
  assert("tooLarge" in oldFit, "fixture: the old constant reservation halts this draft");
  const newFit = fitDraftToBudget(() => ({ body }), piSpecReservation("feature", body));
  assert(
    "result" in newFit && newFit.result.body === body,
    "fixture: the criteria-derived reservation lets the large draft through",
  );
  assert(
    BODY_BUDGET - piSpecReservation("feature", body) >= body.length,
    "fixture: the fitted body plus its reservation stays inside BODY_BUDGET",
  );
}

{
  // A stage-0 render supplied by the caller is reused, not rendered again.
  // This is the seam phase3Draft uses to derive the reservation before the
  // fitter's stage loop without adding a draftSpec call.
  const first = { body: "first" };
  let calls = 0;
  const fitted = fitDraftToBudget(
    () => {
      calls++;
      return { body: "second" };
    },
    0,
    first,
  );
  assert(
    "result" in fitted && fitted.result === first && calls === 0,
    "fitter: a supplied stage-0 draft is reused without another render",
  );

  const budgets: unknown[] = [];
  const compacted = fitDraftToBudget(
    (budget) => {
      budgets.push(budget);
      return { body: "small" };
    },
    0,
    { body: "x".repeat(BODY_BUDGET + 1) },
  );
  assert(
    "result" in compacted &&
      compacted.budget === RENDER_BUDGETS[1] &&
      budgets.length === 1 &&
      budgets[0] === RENDER_BUDGETS[1],
    "fitter: only the compaction stage renders after a supplied stage-0 draft",
  );
}

for (const type of ["epic", "spike"] as const) {
  const body = draftBody(["a", "b"]);
  assert(
    piSpecReservation(type, body) === 0 &&
      codeAppendReservation(undefined, type, undefined, undefined, body) === 0,
    `reservation: ${type} still reserves zero`,
  );
}

console.log(`${specExit() === 0 ? "PASS" : "FAIL"} test-plan-pi-spec-reservation`);
process.exit(specExit());
