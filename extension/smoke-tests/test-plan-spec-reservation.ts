#!/usr/bin/env bun
/** Criteria-derived reservation for the post-fit pi-spec block. */
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_OMISSION_LINE_MAX_CHARS,
  PI_SPEC_SECTION_MAX_CHARS,
  placePiSpecSection,
  piSpecFromDraft,
  piSpecReservation,
  renderPiSpecSection,
} from "../src/plan-pi-spec.ts";
import { draftSpec } from "../src/plan-draft.ts";
import { finalDraftBody } from "../src/plan-gap-disclosure.ts";
import { codeAppendReservation, phase3Draft } from "../src/plan-driver-phase3.ts";
import { BODY_BUDGET, RENDER_BUDGETS, fitDraftToBudget } from "../src/plan-validate.ts";
import { assert, draftBody, specExit } from "./lib/plan-pi-spec-fixture.ts";

const short = draftBody(["a", "b", "c"]);
const shortReservation = piSpecReservation("feature", short, "d");
assert(
  shortReservation < PI_SPEC_SECTION_MAX_CHARS + 2 + PI_SPEC_OMISSION_LINE_MAX_CHARS,
  "reservation: a few short criteria do not pay the full twelve-criterion ceiling",
);
assert(
  piSpecReservation("feature", short, "d") === shortReservation,
  "reservation: the same drafted criteria give the same bytes",
);

const large = `${short}${"x".repeat(47_500 - short.length)}`;
const fitted = fitDraftToBudget(() => ({ body: large }), shortReservation);
assert(
  "result" in fitted && fitted.result.body === large,
  `reservation: a 47,500-character short-criteria draft fits (${large.length} chars)`,
);

const widest = Array.from({ length: 12 }, (_, i) => {
  const prefix = `c${i + 1}`;
  const rest = PI_SPEC_CRITERION_MAX_CHARS - prefix.length;
  return `${prefix}${'"\\'.repeat(Math.floor(rest / 2))}${rest % 2 ? "x" : ""}`;
});
const cases = [
  { body: short, original: undefined },
  { body: draftBody(widest), original: undefined },
  { body: draftBody([...widest, "one more"]), original: undefined },
  {
    body: draftBody([
      ...Array.from({ length: 12 }, () => "a"),
      "x".repeat(PI_SPEC_CRITERION_MAX_CHARS),
      "y".repeat(400),
    ]),
    original: undefined,
  },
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
  assert(
    reservation >= appended,
    `reservation: real placement is covered (${appended} <= ${reservation})`,
  );
  const spec = piSpecFromDraft({ type: "feature", body, title: "d" });
  if (spec && placed.omitted === undefined) {
    const section = renderPiSpecSection({ ...spec, ...(original ? { original } : {}) });
    assert(
      reservation >= section.length,
      `reservation: real render is covered (${section.length} <= ${reservation})`,
    );
  }
}

assert(
  piSpecReservation("epic", short, "d") === 0 && piSpecReservation("spike", short, "d") === 0,
  "reservation: epic and spike still reserve zero",
);
assert(
  shortReservation + large.length <= BODY_BUDGET,
  "reservation: the fitted draft plus hold-back stays inside the body budget",
);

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
assert(
  !phase3.halt && phase3.body.length >= 47_500,
  "reservation: phase3 accepts the large short-criteria draft",
);

// The compaction render has fewer, shorter angle criteria than stage 0. The
// reservation is computed from stage 0 once, and must still cover this render.
const kinds = [
  "acceptance-criterion",
  "test-surface-item",
  "edge-case",
  "reference",
  "out-of-scope",
] as const;
const findings = [
  {
    name: "angle",
    ok: true,
    text: "",
    toolUses: kinds.flatMap((kind) =>
      Array.from({ length: 20 }, (_, i) => ({
        kind,
        text: `${kind}-${i}-${"x".repeat(2950)}`,
        angle: "x",
      })),
    ),
  },
];
const inventoryContext = [{ source: "test", fact: "c".repeat(30_000) }];
const directives = { acceptanceCriteria: [], pitfalls: [], outOfScope: [], operatorOutcomes: [] };
const first = draftSpec(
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
  RENDER_BUDGETS[0],
  "d",
);
const compacted = phase3Draft({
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
if (!compacted.halt) {
  const reservation = codeAppendReservation(undefined, "feature", {
    type: "feature",
    body: first.body,
    title: first.title,
  });
  const placed = placePiSpecSection(compacted.body, "feature", compacted.title);
  assert(
    compacted.compacted === true &&
      reservation >= placed.body.length - compacted.body.length,
    "reservation: the compacted render is covered by the stage-0 reservation",
  );
} else {
  assert(false, "reservation: the compaction fixture must fit");
}

{
  // Placement also renames drafted contract fences. Count that growth instead
  // of letting a large quoted example make the real append exceed the reserve.
  const fenced = `${short}\n\`\`\`pi-spec v1\n{}\n\`\`\`\n`.repeat(2000);
  const reservation = piSpecReservation("feature", fenced, "d");
  const placed = placePiSpecSection(fenced, "feature", "d");
  assert(
    reservation >= placed.body.length - fenced.length,
    `reservation: drafted fence growth is covered (${placed.body.length - fenced.length} <= ${reservation})`,
  );
}

{
  // The default layout renames pi-spec/pi-original labels too, including labels
  // without a v1 suffix; measure that final-path growth as well.
  const fenced = `${short}\n${"```pi-spec\n{}\n```\n".repeat(2000)}`;
  const reservation = piSpecReservation("feature", fenced, "d");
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
  assert(
    reservation >= filed.length - fenced.length,
    `reservation: final-layout label growth is covered (${filed.length - fenced.length} <= ${reservation})`,
  );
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
  assert(
    !actual.halt && actual.body === expected.body && actual.title === expected.title,
    `reservation: ${type} phase-3 body remains byte-identical`,
  );
}

{
  // A corrective gate round can append Acceptance Criteria after phase 3. The
  // reservation must cover that later render too, without another draftSpec call.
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
  const placed = placePiSpecSection(redraft.body, "feature", redraft.title);
  assert(
    placed.omitted === "pi-spec block exceeds the reserved width",
    "reservation: an oversized corrective writeback fails closed with a disclosure",
  );
  assert(
    reservation >= placed.body.length - redraft.body.length,
    `reservation: corrective writeback is covered (${placed.body.length - redraft.body.length} <= ${reservation})`,
  );
}

console.log(`${specExit() === 0 ? "PASS" : "FAIL"} test-plan-spec-reservation`);
process.exit(specExit());
