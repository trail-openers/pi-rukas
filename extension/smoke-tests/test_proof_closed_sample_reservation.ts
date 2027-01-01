#!/usr/bin/env bun
import assert from "node:assert/strict";
import { draftSpec } from "../src/plan-draft.ts";
import { phase3Draft } from "../src/plan-driver-phase3.ts";
import { finalDraftBody } from "../src/plan-gap-disclosure.ts";
import { parsePiSpec } from "../src/lean/spec.ts";
import {
  PI_SPEC_OMISSION_LINE_MAX_CHARS,
  PI_SPEC_SECTION_MAX_CHARS,
} from "../src/plan-pi-spec.ts";
import {
  BODY_BUDGET,
  FORGE_BODY_MAX,
  RENDER_BUDGETS,
  fitDraftToBudget,
} from "../src/plan-render-budget.ts";

const directives = {
  acceptanceCriteria: ["a", "b", "c"],
  pitfalls: [],
  outOfScope: [],
  operatorOutcomes: [],
};
const hidden = Array.from({ length: 12 }, (_, i) => `${i}-${"\\".repeat(497)}`);
const findings = [
  {
    name: "angle",
    ok: true,
    text: "summary",
    toolUses: [
      {
        kind: "reference" as const,
        text: `reference\n\`\`\`md\n${"r".repeat(300)}\n\`\`\`\n`,
        angle: "a",
      },
    ],
  },
];
function inventory(padding: number) {
  return [
    {
      source: "test",
      fact: `context\n\`\`\`md\n## Acceptance criteria\n${hidden
        .map((text) => `- ${text}`)
        .join("\n")}\n\`\`\`\n${"c".repeat(padding)}\n${"ˋˋˋpi-spec v1\n{}\nˋˋˋ\n".repeat(50)}`,
    },
  ];
}
const initial = draftSpec(
  "feature",
  "d",
  findings,
  inventory(0),
  [],
  [],
  0,
  directives,
  [],
  undefined,
  RENDER_BUDGETS[0],
  "d",
);
const first = draftSpec(
  "feature",
  "d",
  findings,
  inventory(47_200 - initial.body.length),
  [],
  [],
  0,
  directives,
  [],
  undefined,
  RENDER_BUDGETS[0],
  "d",
);
const legacyReservation = PI_SPEC_SECTION_MAX_CHARS + 2 + PI_SPEC_OMISSION_LINE_MAX_CHARS;
const oldFit = fitDraftToBudget(() => first, legacyReservation);
assert.equal("result" in oldFit, true, "the base reservation must accept this fixture");
assert.equal(first.body.length <= BODY_BUDGET - legacyReservation, true);

const outcome = phase3Draft({
  type: "feature",
  descriptor: "d",
  title: "d",
  findings,
  inventoryContext: inventory(47_200 - initial.body.length),
  directives,
  depth: 0,
  priorContext: [],
  failedAngles: [],
  timings: () => [],
});
assert.equal(
  outcome.halt,
  undefined,
  "a 47,200-character draft with three visible criteria must not be halted by bullets inside a closed sample",
);
if (!outcome.halt) {
  const filed = finalDraftBody(
    outcome.body,
    [],
    [],
    undefined,
    [],
    undefined,
    { risk: undefined, sourceIssue: undefined },
    { type: "feature", title: outcome.title },
  );
  assert.equal(filed.length <= FORGE_BODY_MAX, true);
  assert.equal(parsePiSpec(filed).ok, true);
  assert(
    outcome.specReservation >= filed.length - outcome.body.length,
    "the reservation must cover the real closed-sample append",
  );
}
