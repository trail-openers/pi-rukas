import assert from "node:assert/strict";
import { draftSpec } from "../src/plan-draft.ts";
import { phase3Draft } from "../src/plan-driver-phase3.ts";
import { placePiSpecSection } from "../src/plan-pi-spec.ts";
import { FORGE_BODY_MAX, RENDER_BUDGETS } from "../src/plan-render-budget.ts";

const directives = {
  acceptanceCriteria: ["a", "b", "c"],
  pitfalls: Array.from({ length: 12 }, (_, i) => `p${i}-${"p".repeat(497)}`),
  outOfScope: [],
  operatorOutcomes: [],
};
const inventoryContext = [
  { source: "test", fact: `context\n\`\`\`md\nquoted\n${"x".repeat(41_000)}` },
];
const rendered = draftSpec(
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
  RENDER_BUDGETS[0],
  "d",
);
const placed = placePiSpecSection(rendered.body, "feature", rendered.title);
assert.equal(placed.omitted, undefined);
assert(placed.body.length <= FORGE_BODY_MAX);
assert(placed.body.length - rendered.body.length < 500);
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
assert.equal(outcome.halt, undefined, "a 47,500-character draft with three short ACs must fit");
