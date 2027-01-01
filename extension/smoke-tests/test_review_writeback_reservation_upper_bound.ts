#!/usr/bin/env bun
import assert from "node:assert/strict";
import { draftSpec } from "../src/plan-draft.ts";
import { phase3Draft } from "../src/plan-driver-phase3.ts";
import {
  PI_SPEC_OMISSION_LINE_MAX_CHARS,
  PI_SPEC_SECTION_MAX_CHARS,
  placePiSpecSection,
} from "../src/plan-pi-spec.ts";
import { RENDER_BUDGETS } from "../src/plan-validate.ts";

const directives = {
  acceptanceCriteria: ["a", "b", "c"],
  pitfalls: [],
  outOfScope: [],
  operatorOutcomes: [],
};
const fitted = phase3Draft({
  type: "feature",
  descriptor: "d",
  title: "title",
  findings: [],
  inventoryContext: [],
  directives,
  depth: 0,
  priorContext: [],
  failedAngles: [],
  timings: () => [],
});
assert.equal(fitted.halt, undefined);
if (fitted.halt) throw new Error("fixture did not fit");

const redraft = draftSpec(
  "feature",
  "d",
  [],
  [],
  [],
  [],
  0,
  directives,
  [],
  new Map([
    [
      "Acceptance criteria",
      Array.from({ length: 9 }, (_, i) => `(gate resolution) criterion ${i} ${"x".repeat(400)}`),
    ],
  ]),
  RENDER_BUDGETS[0],
  "title",
);
const placed = placePiSpecSection(
  redraft.body,
  "feature",
  redraft.title,
  undefined,
  undefined,
  Number.MAX_SAFE_INTEGER,
);
assert.equal(placed.omitted, undefined);
const reservation =
  (fitted as { specReservation?: number }).specReservation ??
  PI_SPEC_SECTION_MAX_CHARS + 2 + PI_SPEC_OMISSION_LINE_MAX_CHARS;
const append = placed.body.length - redraft.body.length;
assert(
  reservation >= append,
  `fitter reservation ${reservation} does not cover corrective append ${append}`,
);
console.log("PASS test_review_writeback_reservation_upper_bound");
