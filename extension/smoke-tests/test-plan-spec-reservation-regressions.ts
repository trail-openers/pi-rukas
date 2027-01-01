#!/usr/bin/env bun
/** Regressions for criteria-derived reservation inputs and later renders. */
import { draftSpec } from "../src/plan-draft.ts";
import { phase3Draft } from "../src/plan-driver-phase3.ts";
import { finalDraftBody } from "../src/plan-gap-disclosure.ts";
import {
  criteriaBullets,
  criteriaBulletsFromOtherItem,
} from "../src/plan-pi-spec-descriptor.ts";
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  piSpecReservation,
  placePiSpecSection,
} from "../src/plan-pi-spec.ts";
import {
  FORGE_BODY_MAX,
  RENDER_BUDGETS,
  type RenderBudget,
} from "../src/plan-render-budget.ts";
import { assert, draftBody, specExit } from "./lib/plan-pi-spec-fixture.ts";

const emptyDirectives = {
  acceptanceCriteria: [],
  pitfalls: [],
  outOfScope: [],
  operatorOutcomes: [],
};

function render(
  findings: Parameters<typeof draftSpec>[2],
  context: { source: string; fact: string }[],
  directives = emptyDirectives,
  budget: RenderBudget = RENDER_BUDGETS[0] as RenderBudget,
) {
  return draftSpec("feature", "d", findings, context, [], [], 0, directives, [], undefined, budget, "d");
}

{
  // A large ordinary draft must not pay the old twelve-criterion ceiling.
  const outcome = phase3Draft({
    type: "feature",
    descriptor: "d",
    title: "d",
    findings: [],
    inventoryContext: [{ source: "test", fact: "x".repeat(47_500) }],
    directives: { ...emptyDirectives, acceptanceCriteria: ["a", "b", "c"] },
    depth: 0,
    priorContext: [],
    failedAngles: [],
    timings: () => [],
  });
  assert(!outcome.halt && outcome.body.length >= 47_500, "regression: large short-criteria phase 3 fits");
  if (!outcome.halt) {
    const placed = placePiSpecSection(
      outcome.body,
      "feature",
      outcome.title,
      undefined,
      undefined,
      outcome.specReservation,
    );
    assert(placed.omitted === undefined, "regression: the ordinary large draft keeps its block");
    assert(
      outcome.specReservation >= placed.body.length - outcome.body.length,
      "regression: the real large-draft append is reserved",
    );
    assert(placed.body.length <= FORGE_BODY_MAX, "regression: the filed body stays under the forge cap");
    const filed = finalDraftBody(
      outcome.body,
      [],
      [],
      undefined,
      [],
      undefined,
      { risk: undefined, sourceIssue: undefined },
      { type: "feature", title: outcome.title, reservation: outcome.specReservation },
    );
    assert(filed.length <= FORGE_BODY_MAX, "regression: final layout keeps the large body fileable");
  }
}

{
  // Dropped angle ACs and their disclosure must not be charged as live criteria.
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
          text: `ship feature now not\n## Acceptance criteria\n- ${"x".repeat(PI_SPEC_CRITERION_MAX_CHARS)} ${i}`,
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
    assert(outcome.specReservation < 5_000, "regression: dropped raw ACs are not reserved as live bullets");
    const placed = placePiSpecSection(outcome.body, "feature", outcome.title);
    assert(
      outcome.specReservation >= placed.body.length - outcome.body.length,
      "regression: the surviving operator AC is covered",
    );
  }
}

{
  // Compaction can expose criteria hidden by a fence in the stage-0 render.
  const fenceItem = (i: number) =>
    `_c${i}\n- exposed-${i}-${'"\\'.repeat(125)}\n\`\`\`\n${"z".repeat(300)}`;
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
  const context = [
    { source: "test", fact: `context\n\`\`\`md\nquoted\n${"c".repeat(43_000)}` },
  ];
  const first = render(findings, context);
  const second = render(findings, context, emptyDirectives, RENDER_BUDGETS[1] as RenderBudget);
  assert(criteriaBullets(first.body).length === 0, "regression: stage 0 hides the fixture criteria");
  assert(criteriaBullets(second.body).length > 0, "regression: compaction exposes fixture criteria");
  const outcome = phase3Draft({
    type: "feature",
    descriptor: "d",
    title: "d",
    findings,
    inventoryContext: context,
    directives: emptyDirectives,
    depth: 0,
    priorContext: [],
    failedAngles: [],
    timings: () => [],
  });
  assert(!outcome.halt, "regression: the compaction fixture reaches a filing");
  if (!outcome.halt) {
    const placed = placePiSpecSection(
      outcome.body,
      "feature",
      outcome.title,
      undefined,
      undefined,
      outcome.specReservation,
    );
    assert(placed.omitted === undefined, "regression: exposed criteria keep a block within the reservation");
    assert(
      outcome.specReservation >= placed.body.length - outcome.body.length,
      "regression: compaction append is covered",
    );
  }
}

{
  // Operator ACs do not hide angle ACs rendered as suggested criteria.
  const run = (text: string) =>
    phase3Draft({
      type: "feature",
      descriptor: "d",
      title: "d",
      findings: [
        {
          name: "angle",
          ok: true,
          text: "",
          toolUses: [{ kind: "acceptance-criterion" as const, text, angle: "x" }],
        },
      ],
      inventoryContext: [],
      directives: { ...emptyDirectives, acceptanceCriteria: ["operator"] },
      depth: 0,
      priorContext: [],
      failedAngles: [],
      timings: () => [],
    });
  const plain = run("plain angle");
  const headed = run("quoted\n## Acceptance criteria\n- angle exposed");
  assert(!plain.halt && !headed.halt, "regression: both operator/suggested fixtures draft");
  if (!plain.halt && !headed.halt) {
    assert(headed.specReservation > plain.specReservation, "regression: suggested ACs are reserved too");
    const placed = placePiSpecSection(headed.body, "feature", headed.title);
    assert(
      headed.specReservation >= placed.body.length - headed.body.length,
      "regression: operator plus suggested append is covered",
    );
  }
}

{
  // Corrective write-back is measured against its own criteria. Valid long
  // resolutions keep their block; an over-bound resolution still fails closed.
  const directives = { ...emptyDirectives, acceptanceCriteria: ["a", "b", "c"] };
  const first = render([], [], directives);
  const reservation = piSpecReservation("feature", first.body, first.title);
  const small = draftSpec(
    "feature",
    "d",
    [],
    [],
    [],
    [],
    0,
    directives,
    [],
    new Map([["Acceptance criteria", ["resolved 0", "resolved 1", "resolved 2"]]]),
    RENDER_BUDGETS[0] as RenderBudget,
    "d",
  );
  const smallPlaced = placePiSpecSection(
    small.body,
    "feature",
    small.title,
    undefined,
    undefined,
    reservation,
  );
  assert(smallPlaced.omitted === undefined, "regression: a small corrective write-back keeps its block");
  assert(reservation >= smallPlaced.body.length - small.body.length, "regression: small write-back is covered");

  const large = draftSpec(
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
    RENDER_BUDGETS[0] as RenderBudget,
    "d",
  );
  const largePlaced = placePiSpecSection(
    large.body,
    "feature",
    large.title,
    undefined,
    undefined,
    reservation,
  );
  assert(largePlaced.omitted === undefined, "regression: valid long write-back keeps its block");
  assert(largePlaced.spec?.criteria.length === 12, "regression: all valid corrective criteria are embedded");
  const correctiveReservation = piSpecReservation("feature", large.body, large.title);
  assert(
    correctiveReservation >= largePlaced.body.length - large.body.length,
    "regression: the corrective reservation covers the real append",
  );
  const unreserved = placePiSpecSection(large.body, "feature", large.title);
  assert(unreserved.omitted === undefined, "regression: write-back needs no explicit reservation");

  const overLong = draftSpec(
    "feature",
    "d",
    [],
    [],
    [],
    [],
    0,
    directives,
    [],
    new Map([["Acceptance criteria", [`(gate resolution) ${"x".repeat(501)}`]]]),
    RENDER_BUDGETS[0] as RenderBudget,
    "d",
  );
  const overLongPlaced = placePiSpecSection(
    overLong.body,
    "feature",
    overLong.title,
    undefined,
    undefined,
    reservation,
  );
  assert(
    overLongPlaced.omitted?.includes("over the 500-char bound") === true,
    "regression: an over-bound corrective criterion still fails closed",
  );
}

{
  // Drafted label renaming is part of the post-fit append, not free bytes.
  const short = draftBody(["a", "b", "c"]);
  const fenced = `${short}\n\`\`\`pi-spec v1\n{}\n\`\`\`\n`.repeat(2000);
  const reservation = piSpecReservation("feature", fenced, "d");
  const placed = placePiSpecSection(fenced, "feature", "d");
  assert(reservation >= placed.body.length - fenced.length, "regression: placer label growth is covered");
  const filed = finalDraftBody(
    fenced,
    [],
    [],
    undefined,
    [],
    undefined,
    { risk: undefined, sourceIssue: undefined },
    { type: "feature", title: "d", reservation },
  );
  assert(reservation >= filed.length - fenced.length, "regression: final-layout label growth is covered");
}

{
  // A hidden AC section can become visible when a later clipped fence loses its
  // closer. The reservation must include those bullets, while a closed sample
  // in unclipped operator text must not be charged as a possible criterion.
  const hidden = Array.from({ length: 12 }, (_, i) =>
    `${i}-${"h".repeat(500 - String(i).length - 1)}`,
  );
  const stage0 = [
    "```md",
    "## Acceptance criteria",
    ...hidden.map((text) => `- ${text}`),
    "```",
    "## Acceptance criteria",
    "- visible",
  ].join("\n");
  const stage1 = [
    "```md",
    "## Acceptance criteria",
    ...hidden.map((text) => `- ${text}`),
    "## Acceptance criteria",
    "- visible",
  ].join("\n");
  const reservation = piSpecReservation("feature", stage0, "d", undefined, ["visible"]);
  const placed = placePiSpecSection(stage1, "feature", "d");
  assert(
    reservation >= placed.body.length - stage1.length && reservation < 10_000,
    "regression: exposed plain criteria are covered without the old worst-case charge",
  );
  const openItem = `context\n\`\`\`md\n## Acceptance criteria\n${hidden.map((text) => `- ${text}`).join("\n")}`;
  const closedItem = `${openItem}\n\`\`\`\n`;
  assert(
    criteriaBulletsFromOtherItem(openItem, false).length === 12 &&
      criteriaBulletsFromOtherItem(closedItem, false).length === 0 &&
      criteriaBulletsFromOtherItem("## Acceptance criteria\n- unrelated", true).length === 0,
    "regression: only an unclosed fixed sample can expose later criteria",
  );
}

{
  // AC1 with escapable, dropped text: the closed operator sample is not a live
  // criterion, so a 47,500-char draft must not pay the twelve-criterion ceiling.
  const hidden = Array.from({ length: 12 }, (_, i) =>
    `${i}-${'"\\'.repeat(249)}${i % 2 ? "x" : ""}`.slice(0, 500),
  );
  const outcome = phase3Draft({
    type: "feature",
    descriptor: "d",
    title: "d",
    findings: [
      {
        name: "angle",
        ok: true,
        text: "",
        toolUses: [
          {
            kind: "acceptance-criterion",
            text: "before\n```md\nquoted\n```\nafter",
            angle: "x",
          },
        ],
      },
    ],
    inventoryContext: [
      {
        source: "test",
        fact: `context\n\`\`\`md\n## Acceptance criteria\n${hidden.map((text) => `- ${text}`).join("\n")}\n\`\`\`\n${"c".repeat(40_823)}`,
      },
    ],
    directives: { ...emptyDirectives, acceptanceCriteria: ["a", "b", "c"] },
    depth: 0,
    priorContext: [],
    failedAngles: [],
    timings: () => [],
  });
  assert(
    !outcome.halt && outcome.body.length === 47_500,
    "regression: a large short-criteria draft fits despite dropped escaped bullets",
  );
  if (!outcome.halt) {
    assert(
      outcome.specReservation < 5_000,
      "regression: dropped closed-sample bullets do not inflate the reservation",
    );
  }
}

{
  // A prior-context fence can be closed by a reference after ## References.
  // Compaction drops that closer, exposing twelve hidden criteria; the real
  // placer must still be covered by the reservation.
  const hidden = Array.from({ length: 12 }, (_, i) =>
    `${i}-${'"\\'.repeat(249)}${i % 2 ? "x" : ""}`.slice(0, 500),
  );
  const longItem = (prefix: string) => `${prefix}-${"x".repeat(380)}`;
  const findings = [
    {
      name: "angle",
      ok: true,
      text: "",
      toolUses: [
        ...Array.from({ length: 20 }, (_, i) => ({
          kind: "acceptance-criterion" as const,
          text: longItem(`angle-${i}`),
          angle: "x",
        })),
        ...Array.from({ length: 20 }, (_, i) => ({
          kind: "reference" as const,
          text: i === 19 ? `reference-last\n\`\`\`\n${"r".repeat(380)}` : longItem(`reference-${i}`),
          angle: "x",
        })),
        ...Array.from({ length: 20 }, (_, i) => ({
          kind: "edge-case" as const,
          text: longItem(`edge-${i}`),
          angle: "x",
        })),
        ...Array.from({ length: 20 }, (_, i) => ({
          kind: "test-surface-item" as const,
          text: longItem(`test-${i}`),
          angle: "x",
        })),
        ...Array.from({ length: 20 }, (_, i) => ({
          kind: "out-of-scope" as const,
          text: longItem(`scope-${i}`),
          angle: "x",
        })),
      ],
    },
  ];
  const outcome = phase3Draft({
    type: "feature",
    descriptor: "d",
    title: "d",
    findings,
    inventoryContext: [
      {
        source: "test",
        fact: `context\n\`\`\`md\n## Acceptance criteria\n${hidden.map((text) => `- ${text}`).join("\n")}\n${"c".repeat(25_000)}`,
      },
    ],
    directives: emptyDirectives,
    depth: 0,
    priorContext: [],
    failedAngles: [],
    timings: () => [],
  });
  assert(!outcome.halt, "regression: the clipped-closer fixture reaches a filing");
  if (!outcome.halt) {
    assert(
      criteriaBullets(outcome.body).some((text) => text.startsWith("0-")),
      "regression: the fixture exposes the hidden inventory criteria",
    );
    const placed = placePiSpecSection(
      outcome.body,
      "feature",
      outcome.title,
      undefined,
      undefined,
      outcome.specReservation,
    );
    assert(placed.omitted === undefined, "regression: the clipped closer keeps its block reserved");
    assert(
      outcome.specReservation >= placed.body.length - outcome.body.length,
      "regression: the clipped-closer append is covered by a real render",
    );
  }
}

console.log(`${specExit() === 0 ? "PASS" : "FAIL"} test-plan-spec-reservation-regressions`);
process.exit(specExit());
