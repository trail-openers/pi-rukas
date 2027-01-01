import assert from "node:assert/strict";
import { draftSpec } from "../src/plan-draft.ts";
import { piSpecReservation, placePiSpecSection } from "../src/plan-pi-spec.ts";
import { FORGE_BODY_MAX, RENDER_BUDGETS } from "../src/plan-render-budget.ts";

const directives = {
  acceptanceCriteria: ["a"],
  pitfalls: [],
  outOfScope: [],
  operatorOutcomes: [],
};
const first = draftSpec(
  "feature",
  "d",
  [],
  [],
  [],
  [],
  0,
  directives,
  [],
  undefined,
  RENDER_BUDGETS[0],
  "d",
);
const reservation = piSpecReservation("feature", first.body, first.title);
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
      ["resolved 0", "resolved 1", "resolved 2"],
    ],
  ]),
  RENDER_BUDGETS[0],
  "d",
);
const unreserved = placePiSpecSection(redraft.body, "feature", redraft.title);
assert.equal(unreserved.omitted, undefined);
assert(unreserved.body.length <= FORGE_BODY_MAX);
assert(
  reservation >= unreserved.body.length - redraft.body.length,
  "the reservation must cover the real corrective-writeback render",
);
const placed = placePiSpecSection(
  redraft.body,
  "feature",
  redraft.title,
  undefined,
  undefined,
  reservation,
);
assert.equal(placed.omitted, undefined, "a small corrective writeback must keep its spec");
