#!/usr/bin/env bun
/** Regressions for criteria-derived reservation inputs. */
import { draftSpec } from "../src/plan-draft.ts";
import { phase3Draft } from "../src/plan-driver-phase3.ts";
import { criteriaBullets } from "../src/plan-pi-spec-descriptor.ts";
import { piSpecReservation, placePiSpecSection } from "../src/plan-pi-spec.ts";
import { FORGE_BODY_MAX, RENDER_BUDGETS, type RenderBudget } from "../src/plan-render-budget.ts";
import { assert, specExit } from "./lib/plan-pi-spec-fixture.ts";

const emptyDirectives = {
  acceptanceCriteria: [],
  pitfalls: [],
  outOfScope: [],
  operatorOutcomes: [],
};
const fence = "```";

{
  // Conflict filtering removes every angle AC; only the operator AC survives.
  const outcome = phase3Draft({
    type: "feature",
    descriptor: "d",
    title: "d",
    findings: [
      {
        name: "angle",
        ok: true,
        text: "",
        toolUses: Array.from({ length: 12 }, (_, i) => ({
          kind: "acceptance-criterion" as const,
          text: `ship feature now not\n## Acceptance criteria\n- ${"x".repeat(500)} ${i}`,
          angle: "x",
        })),
      },
    ],
    inventoryContext: [{ source: "test", fact: "x".repeat(47_500) }],
    directives: { ...emptyDirectives, acceptanceCriteria: ["ship feature now"] },
    depth: 0,
    priorContext: [],
    failedAngles: [],
    timings: () => [],
  });
  assert(!outcome.halt, "regression: dropped long ACs do not consume the draft budget");
  if (!outcome.halt) {
    const placed = placePiSpecSection(outcome.body, "feature", outcome.title);
    assert(
      outcome.specReservation >= placed.body.length - outcome.body.length,
      "regression: the surviving operator AC is covered",
    );
    assert(
      placed.body.length <= FORGE_BODY_MAX,
      "regression: the accepted body and block stay under the forge cap",
    );
  }
}

{
  // An additional criteria source must not disable the body's fence-blind reading.
  const long = "x".repeat(400);
  const drafted = [
    "```md",
    "quoted",
    "## Acceptance criteria",
    `- ${long}`,
    `- ${long} two`,
    `- ${long} three`,
    "```",
    "## References",
    "- b",
  ].join("\n");
  const compacted = drafted.replace("```\n## References", "## References");
  const reservation = piSpecReservation("feature", drafted, "d", undefined, ["operator"]);
  const placed = placePiSpecSection(compacted, "feature", "d");
  assert(placed.omitted === undefined, "regression: the exposed draft files a block");
  assert(
    reservation >= placed.body.length - compacted.length,
    "regression: additional criteria do not hide fence-exposed bullets",
  );
}

{
  // Independent readings can contain the same text as distinct occurrences.
  const same = `same-${'"'.repeat(400)}`;
  const one = `## Acceptance criteria\n- ${same}`;
  const two = `## Acceptance criteria\n- ${same}\n- ${same}`;
  const reservation = piSpecReservation("feature", one, "d", undefined, [same]);
  const placed = placePiSpecSection(two, "feature", "d");
  assert(placed.omitted === undefined, "regression: duplicate fixture files a block");
  assert(
    reservation >= placed.body.length - two.length,
    "regression: duplicate occurrences are both reserved",
  );
}

{
  // A headed suggested item can expose the plain suggested bullets after it.
  const headed = `_c0\n${fence}md\n## Acceptance criteria\n- headed\n${"p".repeat(250)}`;
  const plain = Array.from(
    { length: 5 },
    (_, i) => `plain-${i}-${'"'.repeat(350)}${i === 0 ? `\n${fence}` : ""}`,
  );
  const findings = [
    {
      name: "angle",
      ok: true,
      text: "",
      toolUses: [
        { kind: "acceptance-criterion" as const, text: headed, angle: "x" },
        ...plain.map((text) => ({ kind: "acceptance-criterion" as const, text, angle: "x" })),
        ...Array.from({ length: 20 }, (_, i) => ({
          kind: "reference" as const,
          text: `reference-${i}-${"r".repeat(380)}`,
          angle: "x",
        })),
      ],
    },
  ];
  const inventoryContext = [
    { source: "test", fact: `context\n${fence}md\nquoted\n${"c".repeat(43_000)}` },
  ];
  const directives = { ...emptyDirectives, acceptanceCriteria: [`operator\n${fence}`] };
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
  assert(
    criteriaBullets(second.body).some((text) => text.startsWith("plain-")),
    "regression: compaction exposes a plain suggested AC",
  );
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
  assert(!outcome.halt, "regression: suggested-AC fixture reaches compaction");
  if (!outcome.halt) {
    const placed = placePiSpecSection(outcome.body, "feature", outcome.title);
    assert(
      outcome.specReservation >= placed.body.length - outcome.body.length,
      "regression: suggested ACs exposed by compaction are reserved",
    );
  }
  assert(first.body.length > second.body.length, "regression: fixture uses both budget stages");
}

console.log(`${specExit() === 0 ? "PASS" : "FAIL"} test-plan-spec-reservation-regressions`);
process.exit(specExit());
