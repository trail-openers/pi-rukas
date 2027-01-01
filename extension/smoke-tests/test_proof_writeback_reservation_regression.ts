#!/usr/bin/env bun
import assert from "node:assert/strict";
import { draftSpec } from "../src/plan-draft.ts";
import { phase3Draft } from "../src/plan-driver-phase3.ts";
import { placePiSpecSection } from "../src/plan-pi-spec.ts";
import { FORGE_BODY_MAX, RENDER_BUDGETS } from "../src/plan-render-budget.ts";

const directives = {
  acceptanceCriteria: ["a", "b", "c"],
  pitfalls: [],
  outOfScope: [],
  operatorOutcomes: [],
};
const args = {
  type: "feature" as const,
  descriptor: "d",
  title: "d",
  findings: [],
  inventoryContext: [],
  directives,
  depth: 0,
  priorContext: [],
  failedAngles: [],
  timings: () => [],
};
const fitted = phase3Draft(args);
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
      Array.from({ length: 3 }, (_, i) => `(gate resolution) ${i}-${"x".repeat(400)}`),
    ],
  ]),
  RENDER_BUDGETS[0] as (typeof RENDER_BUDGETS)[number],
  "d",
);
const unreserved = placePiSpecSection(
  redraft.body,
  "feature",
  redraft.title,
  undefined,
  undefined,
  Number.MAX_SAFE_INTEGER,
);
assert.equal(unreserved.omitted, undefined);
assert(unreserved.body.length <= FORGE_BODY_MAX, "the corrective draft must fit the forge cap");
assert.equal(unreserved.spec?.criteria.length, 6);

const reserved = (fitted as { specReservation?: number }).specReservation;
const placed = placePiSpecSection(
  redraft.body,
  "feature",
  redraft.title,
  undefined,
  undefined,
  reserved,
);

assert.equal(
  placed.omitted,
  undefined,
  "a valid corrective write-back must keep its pi-spec block instead of being dropped by the stale reservation",
);
assert.equal(placed.spec?.criteria.length, 6);
