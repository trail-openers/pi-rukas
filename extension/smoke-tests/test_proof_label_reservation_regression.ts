#!/usr/bin/env bun
import assert from "node:assert/strict";
import { draftSpec } from "../src/plan-draft.ts";
import { phase3Draft } from "../src/plan-driver-phase3.ts";
import { finalDraftBody } from "../src/plan-gap-disclosure.ts";
import { parsePiSpec } from "../src/lean/spec.ts";
import { FORGE_BODY_MAX, RENDER_BUDGETS } from "../src/plan-render-budget.ts";

const unit = "```pi-spec v1\n{}\n```\n";
const fact = unit.repeat(800) + "x".repeat(46_500 - unit.length * 800);
const directives = {
  acceptanceCriteria: ["a", "b", "c"],
  pitfalls: [],
  outOfScope: [],
  operatorOutcomes: [],
};
const inventoryContext = [{ source: "test", fact }];
const drafted = draftSpec(
  "feature",
  "d",
  [],
  inventoryContext,
  [],
  [],
  0,
  directives,
  [],
  undefined,
  RENDER_BUDGETS[0] as (typeof RENDER_BUDGETS)[number],
  "d",
);
assert.equal(drafted.body.length, 47_040);
const filed = finalDraftBody(
  drafted.body,
  [],
  [],
  undefined,
  [],
  undefined,
  { risk: undefined, sourceIssue: undefined },
  { type: "feature", title: drafted.title },
);
assert(filed.length <= FORGE_BODY_MAX, "the real filing must remain below the forge cap");
assert.equal(parsePiSpec(filed).ok, true, "the real filing must retain a readable spec");

const outcome = phase3Draft({
  type: "feature",
  descriptor: "d",
  title: "d",
  findings: [],
  inventoryContext,
  directives,
  depth: 0,
  priorContext: [],
  failedAngles: [],
  timings: () => [],
});
assert.equal(
  outcome.halt,
  undefined,
  "a label-heavy 47,040-character draft must keep fitting instead of paying an unbounded label reservation",
);
if (!outcome.halt) {
  assert.equal(outcome.body.length, 47_040);
  assert(
    outcome.specReservation >= filed.length - outcome.body.length,
    "the reservation must cover the real label-renaming append",
  );
}
