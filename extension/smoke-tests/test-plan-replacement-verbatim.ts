#!/usr/bin/env bun
import { rewordNotRun } from "../src/lean-direct-proof-review-budget-end.ts";
import type { OperatorDirectives } from "../src/plan-directives.ts";
import { type AngleFindings, draftSpec } from "../src/plan-draft.ts";
import { correctiveRedraft } from "../src/plan-driver-redraft.ts";
import { RENDER_BUDGETS } from "../src/plan-render-budget.ts";
import type { PlanGap } from "../src/plan-types.ts";
import { type ResolvedDecision, renderOpenQuestions } from "../src/plan-writeback.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const D = String.fromCharCode(36);
const patterns = [`${D}\``, `${D}'`, `${D}&`, `${D}${D}`, `${D}1`];
const patternText = patterns.join(" ");
const NO_DIRS: OperatorDirectives = {
  acceptanceCriteria: [],
  pitfalls: [],
  outOfScope: [],
  testSurface: [],
  decomposition: [],
  neverClaim: [],
  operatorOutcomes: [],
};
const findings: AngleFindings[] = [];
const descriptor = "render replacement patterns verbatim";

function draft(
  openQuestions: string[],
  decisions: ResolvedDecision[],
  budget: (typeof RENDER_BUDGETS)[number],
) {
  return draftSpec(
    "bug",
    descriptor,
    findings,
    [],
    openQuestions,
    [],
    0,
    NO_DIRS,
    decisions,
    undefined,
    budget,
  );
}

function openQuestionsSection(body: string): string {
  const start = body.indexOf("## Open Questions");
  const end = body.indexOf("\n## ", start + 1);
  return body.slice(start, end === -1 ? body.length : end);
}

for (const [stage, budget] of RENDER_BUDGETS.entries()) {
  const open = `open ${patternText}`;
  const decision: ResolvedDecision = {
    description: `decision ${patternText}`,
    resolution: `resolution ${patternText}`,
  };
  const result = draft([open], [decision], budget);
  const plainText = "x".repeat(patternText.length);
  const plain = draft(
    [`open ${plainText}`],
    [{ description: `decision ${plainText}`, resolution: `resolution ${plainText}` }],
    budget,
  );
  const baseline = draft([], [], budget);
  const rendered = renderOpenQuestions([open], [{ ...decision, writtenBack: false }]);

  assert(
    result.body.includes(open) &&
      result.body.includes(decision.description) &&
      result.body.includes(decision.resolution),
    `stage ${stage}: open question and resolved decision text is literal`,
  );
  for (const pattern of patterns) {
    assert(
      result.body.includes(pattern),
      `stage ${stage}: ${JSON.stringify(pattern)} is preserved`,
    );
  }
  assert(
    result.body.split("## Context & motivation").length - 1 === 1,
    `stage ${stage}: the body is not re-inserted`,
  );
  assert(
    !openQuestionsSection(result.body).includes("- (none)"),
    `stage ${stage}: non-empty sections do not retain the placeholder`,
  );
  assert(
    !result.body.includes("## Open Questions\n\n- (none)"),
    `stage ${stage}: the returned body has no Open Questions placeholder`,
  );
  const openOnly = draft([open], [], budget);
  const decisionsOnly = draft([], [decision], budget);
  assert(
    !openQuestionsSection(openOnly.body).includes("- (none)") &&
      !openQuestionsSection(decisionsOnly.body).includes("- (none)"),
    `stage ${stage}: either non-empty input family removes the placeholder`,
  );
  assert(
    result.body.length === baseline.body.length - "- (none)".length + rendered.length,
    `stage ${stage}: body growth is exactly the rendered item text`,
  );
  assert(
    result.body.length === plain.body.length,
    `stage ${stage}: dollar patterns do not change body length`,
  );
  // draftSpec has no compaction result field; inspect it structurally.
  assert(
    (result as { compacted?: unknown }).compacted === undefined,
    `stage ${stage}: draftSpec is not compacted at normal size`,
  );
}

for (const [stage, budget] of RENDER_BUDGETS.entries()) {
  const gap: PlanGap = {
    severity: "CRITICAL",
    description: `gap ${patternText}`,
    resolution: `state ${patternText} in the Edge cases section`,
    resolutionType: "concrete",
  };
  let body = "";
  correctiveRedraft([gap], {
    type: "bug",
    descriptor,
    findings,
    inventoryContext: [],
    openQuestions: [`open ${patternText}`],
    outOfScope: [],
    depth: 0,
    directives: NO_DIRS,
    chosenBudget: budget,
    setCarried: () => {},
    setTitleBody: (_title, nextBody) => {
      body = nextBody;
    },
  });
  assert(
    body.includes(`gap ${patternText}`) &&
      body.includes(`state ${patternText} in the Edge cases section`) &&
      body.includes(`open ${patternText}`),
    `corrective stage ${stage}: open question and resolved decision text is literal`,
  );
  for (const pattern of patterns) {
    assert(
      body.includes(pattern),
      `corrective stage ${stage}: ${JSON.stringify(pattern)} is preserved`,
    );
  }
  assert(
    body.split("## Context & motivation").length - 1 === 1,
    `corrective stage ${stage}: the body is not re-inserted`,
  );
  assert(
    !openQuestionsSection(body).includes("- (none)"),
    `corrective stage ${stage}: non-empty sections do not retain the placeholder`,
  );
}

// The fixture needs only the verdict.why field read by rewordNotRun.
const judged = [{ verdict: { why: "ended by the undefined bound" } }] as unknown as Parameters<
  typeof rewordNotRun
>[0];
for (const pattern of patterns) {
  const [row] = rewordNotRun(judged, pattern);
  assert(
    row?.verdict.why === `ended by the ${pattern}`,
    `rewordNotRun inserts ${JSON.stringify(pattern)} verbatim`,
  );
}

process.exit(exit);
