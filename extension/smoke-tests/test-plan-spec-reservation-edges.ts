#!/usr/bin/env bun
/** Adversarial edges for the criteria-derived post-fit spec reservation. */
import { strict as assert } from "node:assert";
import { test } from "bun:test";
import { draftSpec } from "../src/plan-draft.ts";
import { codeAppendReservation, phase3Draft } from "../src/plan-driver-phase3.ts";
import {
  placePiSpecSection,
  piSpecReservation,
} from "../src/plan-pi-spec.ts";
import { criteriaBullets, sectionLines } from "../src/plan-pi-spec-descriptor.ts";
import {
  BODY_BUDGET,
  FORGE_BODY_MAX,
  RENDER_BUDGETS,
  type RenderBudget,
} from "../src/plan-render-budget.ts";
import { draftBody } from "./lib/plan-pi-spec-fixture.ts";

test("compaction cannot expose a spec larger than the stage-0 reservation", () => {
  // The inventory opens a fence before the real Acceptance criteria heading.
  // Stage 0 finds the closing fence in the first clipped AC item and hides the
  // heading; stage 1 clips that closer away and exposes the quoted bullets.
  const fenceItem = (i: number) =>
    `_c${i}\n- exposed-${i}-${"\"\\".repeat(125)}\n\`\`\`\n${"z".repeat(300)}`;
  const findings = [
    {
      name: "angle",
      ok: true,
      text: "",
      toolUses: [
        ...Array.from({ length: 10 }, (_, i) => ({
          kind: "acceptance-criterion" as const,
          text: fenceItem(i),
          angle: "x",
        })),
        ...Array.from({ length: 20 }, (_, i) => ({
          kind: "reference" as const,
          text: `reference-${i}-${"r".repeat(380)}`,
          angle: "x",
        })),
      ],
    },
  ];
  const inventoryContext = [
    { source: "test", fact: `context\n\`\`\`md\nquoted\n${"c".repeat(56_200)}` },
  ];
  const directives = {
    acceptanceCriteria: [],
    pitfalls: [],
    outOfScope: [],
    operatorOutcomes: [],
  };
  const render = (budget: RenderBudget) =>
    draftSpec(
      "feature",
      "d",
      findings,
      inventoryContext,
      [],
      [],
      0,
      directives,
      [],
      undefined,
      budget,
      "d",
    );
  const first = render(RENDER_BUDGETS[0] as RenderBudget);
  const second = render(RENDER_BUDGETS[1] as RenderBudget);
  const reservation = piSpecReservation("feature", first.body, first.title);
  const placed = placePiSpecSection(second.body, "feature", second.title);
  const appended = placed.body.length - second.body.length;
  const accepted = second.body.length <= BODY_BUDGET - reservation;
  assert(
    !accepted || reservation >= appended,
    `stage-0 reservation must cover the compacted append (${reservation} < ${appended})`,
  );
  assert(criteriaBullets(first.body).length === 0, "fixture: stage 0 hides the criteria");
  assert(criteriaBullets(second.body).length > 0, "fixture: compaction exposes criteria");

  const outcome = phase3Draft({
    type: "feature",
    descriptor: "d",
    title: "d",
    findings,
    inventoryContext,
    directives,
    depth: 0,
    priorContext: [],
    failedAngles: [],
    timings: () => [],
  });
  if (!outcome.halt) {
    const outcomePlaced = placePiSpecSection(outcome.body, "feature", outcome.title);
    const outcomeAppend = outcomePlaced.body.length - outcome.body.length;
    const outcomeReservation = codeAppendReservation(undefined, "feature", {
      type: "feature",
      body: first.body,
      title: first.title,
    });
    assert(
      outcomeReservation >= outcomeAppend,
      `accepted phase-3 render is covered (${outcomeReservation} < ${outcomeAppend})`,
    );
    assert(
      outcome.body.length + outcomeAppend <= FORGE_BODY_MAX,
      "accepted phase-3 render cannot exceed the forge body limit",
    );
  }
});

test("original references are measured with JSON escaping", () => {
  const body = draftBody(["a"]);
  const original = { id: "\u0001".repeat(64), sha256: "0".repeat(64) };
  const reservation = piSpecReservation("feature", body, "d", original);
  const placed = placePiSpecSection(body, "feature", "d", undefined, original);
  assert.equal(placed.omitted, undefined);
  assert(
    reservation >= placed.body.length - body.length,
    `control-character id is covered (${reservation} < ${placed.body.length - body.length})`,
  );
});

test("repeated unterminated fence openers do not cause quadratic lookahead", () => {
  const count = 4_000;
  const body = `## Acceptance criteria\n${Array.from({ length: count }, () => "~~~ x").join("\n")}\n- real`;
  const start = performance.now();
  const lines = sectionLines(body, "Acceptance criteria");
  const elapsed = performance.now() - start;
  assert.equal(lines.length, count + 1);
  assert(elapsed < 1_500, `fence walk took ${elapsed.toFixed(0)}ms for ${count} openers`);
});
