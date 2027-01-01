#!/usr/bin/env bun
/** Criteria-derived reservation for the post-fit pi-spec block. */
import { draftSpec } from "../src/plan-draft.ts";
import { codeAppendReservation, phase3Draft } from "../src/plan-driver-phase3.ts";
import { finalDraftBody } from "../src/plan-gap-disclosure.ts";
import {
  criteriaBullets,
  criteriaBulletsFromItem,
  sectionLines,
} from "../src/plan-pi-spec-descriptor.ts";
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_MAX_CRITERIA,
  PI_SPEC_OMISSION_LINE_MAX_CHARS,
  PI_SPEC_SECTION_MAX_CHARS,
  piSpecFromDraft,
  piSpecReservation,
  placePiSpecSection,
  renderPiSpecSection,
} from "../src/plan-pi-spec.ts";
import {
  BODY_BUDGET,
  FORGE_BODY_MAX,
  RENDER_BUDGETS,
  type RenderBudget,
  fitDraftToBudget,
} from "../src/plan-render-budget.ts";
import { assert, draftBody, specExit } from "./lib/plan-pi-spec-fixture.ts";

const short = draftBody(["a", "b", "c"]);
const oldReservation = PI_SPEC_SECTION_MAX_CHARS + 2 + PI_SPEC_OMISSION_LINE_MAX_CHARS;

function finalAppend(body: string, title: string, reservation: number): number {
  const duplicate = { risk: undefined, sourceIssue: undefined };
  const assembled = finalDraftBody(body, [], [], undefined, [], undefined, duplicate);
  const filed = finalDraftBody(body, [], [], undefined, [], undefined, duplicate, {
    type: "feature",
    title,
    reservation,
  });
  return filed.length - assembled.length;
}

{
  const reservation = piSpecReservation("feature", short, "d");
  const large = `${short}${"x".repeat(47_500 - short.length)}`;
  const fitted = fitDraftToBudget(() => ({ body: large }), reservation);
  assert("result" in fitted, "reservation: the criteria-derived hold-back admits the large draft");
  if ("result" in fitted) assert(fitted.result.body === large, "reservation: the accepted bytes are unchanged");
  const old = fitDraftToBudget(() => ({ body: large }), oldReservation);
  assert("tooLarge" in old, "reservation: the old constant reservation still halts this fixture");
  assert(reservation + large.length <= BODY_BUDGET, "reservation: draft plus hold-back stays in the body budget");
}

{
  const widest = Array.from({ length: PI_SPEC_MAX_CRITERIA }, (_, i) => {
    const prefix = `c${i + 1}`;
    const rest = PI_SPEC_CRITERION_MAX_CHARS - prefix.length;
    return `${prefix}${'"\\'.repeat(Math.floor(rest / 2))}${rest % 2 ? "x" : ""}`;
  });
  const cases = [
    { body: short, original: undefined },
    { body: draftBody(widest), original: undefined },
    { body: draftBody([...widest, "one more"]), original: undefined },
    { body: draftBody(["x".repeat(PI_SPEC_CRITERION_MAX_CHARS + 1)]), original: undefined },
    {
      body: draftBody(["a"]),
      original: { id: "x".repeat(64), sha256: "0".repeat(64) },
    },
  ];
  for (const { body, original } of cases) {
    const reservation = piSpecReservation("feature", body, "d", original);
    const placed = placePiSpecSection(body, "feature", "d", undefined, original);
    const appended = placed.body.length - body.length;
    assert(reservation >= appended, `reservation: real append covered (${appended} <= ${reservation})`);
    const spec = piSpecFromDraft({ type: "feature", body, title: "d" });
    if (spec && placed.omitted === undefined) {
      const section = renderPiSpecSection({ ...spec, ...(original ? { original } : {}) });
      assert(reservation >= section.length, `reservation: real render covered (${section.length} <= ${reservation})`);
    }
  }
}

{
  const first = piSpecReservation("feature", short, "d");
  assert(piSpecReservation("feature", short, "d") === first, "reservation: identical criteria give identical bytes");
  assert(
    codeAppendReservation(undefined, "feature", { type: "feature", body: short, title: "d" }) === first,
    "reservation: the fitter uses the same criteria-derived hold-back",
  );
  assert(piSpecReservation("epic", short, "d") === 0, "reservation: epic reserves zero");
  assert(piSpecReservation("spike", short, "d") === 0, "reservation: spike reserves zero");
}

{
  const phase3 = phase3Draft({
    type: "feature",
    descriptor: "d",
    title: "d",
    findings: [],
    inventoryContext: [{ source: "test", fact: "x".repeat(47_500) }],
    directives: {
      acceptanceCriteria: ["a", "b", "c"],
      pitfalls: [],
      outOfScope: [],
      operatorOutcomes: [],
    },
    depth: 0,
    priorContext: [],
    failedAngles: [],
    timings: () => [],
  });
  assert(!phase3.halt && phase3.body.length >= 47_500, "reservation: phase3 accepts the large short-criteria draft");
}

{
  // Compaction can expose bullets hidden by a fence in the stage-0 render.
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
  assert(!accepted || reservation >= appended, "reservation: compaction cannot expose an uncovered block");
  assert(criteriaBullets(first.body).length === 0, "reservation: fixture hides stage-0 criteria");
  assert(criteriaBullets(second.body).length > 0, "reservation: fixture exposes compacted criteria");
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
    const outcomeReservation = outcome.specReservation;
    assert(outcomeReservation >= outcomeAppend, "reservation: accepted phase-3 render is covered");
    assert(outcome.body.length + outcomeAppend <= FORGE_BODY_MAX, "reservation: accepted render stays under the forge cap");
  }
}

{
  const drafted = [
    "```md",
    "quoted",
    "## Acceptance criteria",
    "- a",
    "```",
    "## References",
    "- b",
  ].join("\n");
  const compacted = drafted.replace("```\n## References", "## References");
  const reservation = piSpecReservation("feature", drafted, "d");
  const placed = placePiSpecSection(compacted, "feature", "d");
  assert(criteriaBullets(drafted).length === 0, "reservation: fixture hides the fenced AC heading");
  assert(criteriaBullets(compacted).length === 1, "reservation: fixture exposes the compacted AC heading");
  assert(placed.omitted === undefined, "reservation: the exposed draft files a real block");
  assert(reservation >= placed.body.length - compacted.length, "reservation: closing-fence exposure is covered");
}

{
  const drafted = [
    "```md",
    "## Acceptance criteria",
    "- a",
    "```",
    "## Suggested additional criteria",
    "- s",
    "## References",
    "- r",
  ].join("\n");
  const exposed = draftBody(["a", "s", "r"]);
  const reservation = piSpecReservation("feature", drafted, "d");
  const placed = placePiSpecSection(exposed, "feature", "d");
  assert(placed.omitted === undefined, "reservation: later-section fixture files a real block");
  assert(reservation >= placed.body.length - exposed.length, "reservation: unstable later headings are covered");
}

{
  const descriptor = "d".repeat(200);
  const drafted = [
    "## Context & motivation",
    "",
    "```",
    `Descriptor: ${descriptor}`,
    "```",
    "",
    "## Acceptance criteria",
    "",
    "- a",
  ].join("\n");
  const exposed = drafted.replace("```\n", "");
  const reservation = piSpecReservation("feature", drafted, "d");
  const placed = placePiSpecSection(exposed, "feature", "d");
  assert(
    reservation >= placed.body.length - exposed.length,
    "reservation: compaction can expose a wider problem field",
  );
}

{
  const body = draftBody(["a"]);
  const original = { id: "\u0001".repeat(64), sha256: "0".repeat(64) };
  const reservation = piSpecReservation("feature", body, "d", original);
  const placed = placePiSpecSection(body, "feature", "d", undefined, original);
  assert(placed.omitted === undefined, "reservation: control-character original still files");
  assert(reservation >= placed.body.length - body.length, "reservation: original JSON escaping is covered");
}

{
  const fenced = `${short}\n\`\`\`pi-spec v1\n{}\n\`\`\`\n`.repeat(2000);
  const reservation = piSpecReservation("feature", fenced, "d");
  const placed = placePiSpecSection(fenced, "feature", "d");
  assert(reservation >= placed.body.length - fenced.length, "reservation: drafted fence growth is covered");
  const filed = finalDraftBody(
    fenced,
    [],
    [],
    undefined,
    [],
    undefined,
    { risk: undefined, sourceIssue: undefined },
    { type: "feature", title: "d" },
  );
  assert(reservation >= filed.length - fenced.length, "reservation: final-layout label growth is covered");
}

{
  const body = draftBody(["a", "b", "c"]);
  const reservation = piSpecReservation("feature", body, "d");
  const provenance = {
    line: "x".repeat(300),
    marker: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`k${i}`, "v".repeat(200)])),
  };
  const filed = finalDraftBody(
    body,
    [],
    [],
    undefined,
    [],
    provenance,
    { risk: undefined, sourceIssue: undefined },
    { type: "feature", title: "d", reservation },
  );
  assert(filed.includes("```pi-spec v1"), "reservation: provenance does not consume the spec hold-back");
  assert(filed.length <= FORGE_BODY_MAX, "reservation: provenance and spec stay under the forge cap");
}

{
  const directives = {
    acceptanceCriteria: ["a", "b", "c"],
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
  const writebackMap = new Map([
    [
      "Acceptance criteria",
      Array.from({ length: 9 }, (_, i) => `(gate resolution) criterion ${i} ${"x".repeat(400)}`),
    ],
  ]);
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
    writebackMap,
    RENDER_BUDGETS[0],
    "d",
  );
  const placed = placePiSpecSection(redraft.body, "feature", redraft.title, undefined, undefined, reservation);
  assert(placed.omitted === "pi-spec block exceeds the reserved width", "reservation: oversized corrective writeback fails closed");
  assert(reservation >= placed.body.length - redraft.body.length, "reservation: corrective omission stays covered");
  assert(finalAppend(redraft.body, redraft.title, reservation) <= reservation, "reservation: final layout keeps the reservation");
}

{
  const directives = {
    acceptanceCriteria: ["a", "b", "c"],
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
    new Map([["Acceptance criteria", ["(gate resolution) a short criterion"]]]),
    RENDER_BUDGETS[0],
    "d",
  );
  const placed = placePiSpecSection(redraft.body, "feature", redraft.title, undefined, undefined, reservation);
  assert(placed.omitted === undefined, "reservation: a small corrective writeback still files");
  assert(reservation >= placed.body.length - redraft.body.length, "reservation: small writeback is covered");
  assert(finalAppend(redraft.body, redraft.title, reservation) <= reservation, "reservation: final layout keeps a small writeback");
}

for (const type of ["epic", "spike"] as const) {
  const directives = { acceptanceCriteria: [], pitfalls: [], outOfScope: [], operatorOutcomes: [] };
  const expected = draftSpec(
    type,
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
  const actual = phase3Draft({
    type,
    descriptor: "d",
    title: "d",
    findings: [],
    inventoryContext: [],
    directives,
    depth: 0,
    priorContext: [],
    failedAngles: [],
    timings: () => [],
  });
  assert(!actual.halt && actual.body === expected.body, `reservation: ${type} phase-3 body remains byte-identical`);
}

{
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
      directives: {
        acceptanceCriteria: ["operator"],
        pitfalls: [],
        outOfScope: [],
        operatorOutcomes: [],
      },
      depth: 0,
      priorContext: [],
      failedAngles: [],
      timings: () => [],
    });
  const plain = run("plain angle");
  const headed = run("quoted\n## Acceptance criteria\n- angle exposed");
  assert(
    !plain.halt && !headed.halt && headed.specReservation > plain.specReservation,
    "reservation: operator ACs do not hide an embedded angle AC heading",
  );
}

{
  assert(
    criteriaBulletsFromItem("one\n- two\n_status_").join(",") === "one,two",
    "reservation: multiline candidates use the same bullet reader",
  );
}

{
  const count = 4_000;
  const body = `## Acceptance criteria\n${Array.from({ length: count }, () => "~~~ x").join("\n")}\n- real`;
  const start = performance.now();
  const lines = sectionLines(body, "Acceptance criteria");
  const elapsed = performance.now() - start;
  assert(lines.length === count + 1 && elapsed < 1_500, `reservation: fence walk stays linear (${elapsed.toFixed(0)}ms)`);
}

console.log(`${specExit() === 0 ? "PASS" : "FAIL"} test-plan-spec-reservation`);
process.exit(specExit());
