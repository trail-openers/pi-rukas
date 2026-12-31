#!/usr/bin/env bun
/** Verbatim insertion of model/caller text through draftSpec and expandArgs. */
import { expandArgs } from "../src/commands.ts";
import { correctiveRedraft } from "../src/plan-driver-redraft.ts";
import { type AngleFindings, type PlanItemKindName, draftSpec } from "../src/plan-draft.ts";
import type { OperatorDirectives } from "../src/plan-directives.ts";
import type { PlanGap } from "../src/plan-types.ts";
import { RENDER_BUDGETS, fitDraftToBudget } from "../src/plan-validate.ts";
import type { RenderBudget } from "../src/plan-validate.ts";
import type { ResolvedDecision } from "../src/plan-writeback.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const D = String.fromCharCode(36);
const PATTERNS = [`${D}\``, `${D}'`, `${D}&`, `${D}${D}`, `${D}1`];
const NO_DIRS: OperatorDirectives = {
  acceptanceCriteria: [],
  pitfalls: [],
  outOfScope: [],
  testSurface: [],
  decomposition: [],
  neverClaim: [],
  operatorOutcomes: [],
};
const DESCRIPTOR = "insert replacement-looking item text verbatim";

function withPatterns(label: string): string {
  return `${label} ${PATTERNS.join(" ")} end`;
}

function withoutPatterns(label: string): string {
  let text = `${label} ${PATTERNS.join(" ")} end`;
  for (const pattern of PATTERNS) text = text.split(pattern).join("x");
  return text;
}

function findings(): AngleFindings[] {
  return [
    {
      name: "affected-code",
      ok: true,
      text: "surveyed the renderer",
      toolUses: [{ kind: "acceptance-criterion", text: "insert text verbatim", angle: "test" }],
    },
  ];
}

function decision(text: string): ResolvedDecision {
  return { description: text, resolution: text };
}

function render(
  budget: RenderBudget,
  openQuestions: string[],
  decisions: ResolvedDecision[],
  inputFindings = findings(),
  priorContext: { source: string; fact: string }[] = [],
) {
  return draftSpec(
    "bug",
    DESCRIPTOR,
    inputFindings,
    priorContext,
    openQuestions,
    [],
    0,
    NO_DIRS,
    decisions,
    undefined,
    budget,
  );
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function assertVerbatim(body: string, label: string): void {
  for (const pattern of PATTERNS) {
    assert(body.includes(pattern), `${label}: ${JSON.stringify(pattern)} is literal`);
  }
  assert(count(body, "## Context & motivation") === 1, `${label}: context heading occurs once`);
  assert(
    !body.includes("## Open Questions\n\n- (none)"),
    `${label}: non-empty Open Questions does not retain the placeholder`,
  );
}

// Both render-budget stages, through draftSpec itself. The plain twin differs
// only in the item bytes, so the length delta is exactly the item-text delta.
for (const [index, budget] of RENDER_BUDGETS.entries()) {
  const label = `draft stage ${index}`;
  const patterned = render(budget, [withPatterns("open")], [decision(withPatterns("decision"))]);
  const plain = render(budget, [withoutPatterns("open")], [decision(withoutPatterns("decision"))]);
  assertVerbatim(patterned.body, label);
  const decisionsOnly = render(budget, [], [decision(withPatterns("decision"))]);
  assert(
    !decisionsOnly.body.includes("## Open Questions\n\n- (none)"),
    `${label}: resolved decisions alone remove the Open Questions placeholder`,
  );
  const expectedDelta =
    withPatterns("open").length -
    withoutPatterns("open").length +
    (withPatterns("decision").length - withoutPatterns("decision").length) * 2;
  assert(
    patterned.body.length - plain.body.length === expectedDelta,
    `${label}: body grows only by the open question and decision item text`,
  );
  assert(
    (patterned as { compacted?: boolean }).compacted === undefined,
    `${label}: draftSpec itself does not invent a compacted flag`,
  );
}

// A normal fit stays at stage 0; a large angle/prior-context fixture exercises
// the real stage-0 -> stage-1 fitter and checks both rendered bodies.
{
  const normal = fitDraftToBudget((budget) =>
    render(budget, [withPatterns("open")], [decision(withPatterns("decision"))]),
  );
  assert("result" in normal && normal.compacted === false, "normal size: compacted is false");
}

const LONG_ITEM = `the renderer must ${"x".repeat(2950)} end`;
const LARGE_KINDS = [
  "acceptance-criterion",
  "test-surface-item",
  "edge-case",
  "reference",
  "out-of-scope",
] as const satisfies readonly PlanItemKindName[];

const largeFindings: AngleFindings[] = [
  {
    name: "affected-code",
    ok: true,
    text: "surveyed the renderer",
    toolUses: LARGE_KINDS.flatMap(
      (kind) =>
        Array.from({ length: 20 }, (_, i) => ({
          kind,
          text: `${kind}-${i}: ${LONG_ITEM}`,
          angle: "test",
        })),
    ),
  },
];
const largeContext = Array.from(
  { length: 150 },
  (_, i) => ({ source: "context param", fact: `fact ${i}: ${"c".repeat(119)}` }),
);
{
  const seen: RenderBudget[] = [];
  const fitted = fitDraftToBudget((budget) => {
    seen.push(budget);
    return render(budget, [withPatterns("open")], [decision(withPatterns("decision"))], largeFindings, largeContext);
  });
  assert("result" in fitted && fitted.compacted === true, "large draft: compaction selects stage 1");
  assert(seen.length === 2 && seen[0] === RENDER_BUDGETS[0] && seen[1] === RENDER_BUDGETS[1], "large draft: both budget stages rendered through draftSpec");
  if ("result" in fitted) assertVerbatim(fitted.result.body, "compacted stage 1");
}

// The corrective re-draft uses the same draftSpec path with a real writeback.
for (const [index, budget] of RENDER_BUDGETS.entries()) {
  const gap: PlanGap = {
    severity: "CRITICAL",
    description: withPatterns("gap description"),
    resolution: `state ${withPatterns("resolution")} in the Edge cases section`,
    resolutionType: "concrete",
  };
  let body = "";
  correctiveRedraft([gap], {
    type: "bug",
    descriptor: DESCRIPTOR,
    findings: findings(),
    inventoryContext: [],
    openQuestions: [withPatterns("corrective open")],
    outOfScope: [],
    depth: 0,
    directives: NO_DIRS,
    chosenBudget: budget,
    setCarried: () => {},
    setTitleBody: (_title, nextBody) => {
      body = nextBody;
    },
  });
  assertVerbatim(body, `corrective re-draft stage ${index}`);
}

// expandArgs is one pass: argument text containing another placeholder must not
// be expanded again after insertion.
{
  const args = PATTERNS.join(" ");
  const tokens = args.split(" ");
  const body = "$ARGUMENTS|$@|$1|$2|$3|$4|$5|$6";
  const expected = [args, args, ...tokens, "$6"].join("|");
  const actual = expandArgs(body, args);
  assert(actual === expected, "expandArgs inserts every argument and positional token verbatim");
  assert(actual.endsWith("|$6"), "expandArgs leaves an unknown positional placeholder untouched");

  const tenArgs = "a b c d e f g h i j";
  const tenBody = Array.from({ length: 10 }, (_, i) => `$${i + 1}`).join("|");
  assert(
    expandArgs(tenBody, tenArgs) === tenArgs.split(" ").join("|"),
    "expandArgs distinguishes multi-digit positional placeholders",
  );
}

process.exit(exit);
