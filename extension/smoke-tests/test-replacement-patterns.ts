#!/usr/bin/env bun
/** Regression coverage for verbatim insertion at the two replacement sinks. */
import assert from "node:assert/strict";
import { expandArgs } from "../src/commands.ts";
import { rewordNotRun } from "../src/lean-direct-proof-review-budget-end.ts";
import type { OperatorDirectives } from "../src/plan-directives.ts";
import { draftSpec } from "../src/plan-draft.ts";
import { correctiveRedraft } from "../src/plan-driver-redraft.ts";
import type { AngleFindings } from "../src/plan-findings.ts";
import { RENDER_BUDGETS } from "../src/plan-render-budget.ts";
import type { PlanGap } from "../src/plan-types.ts";
import type { RenderBudget } from "../src/plan-validate.ts";
import type { ResolvedDecision } from "../src/plan-writeback.ts";

const D = String.fromCharCode(36);
const sequences = [
  D + String.fromCharCode(96),
  D + String.fromCharCode(39),
  `${D}&`,
  D + D,
  `${D}1`,
];
const NO_DIRS: OperatorDirectives = {
  acceptanceCriteria: [],
  pitfalls: [],
  outOfScope: [],
  testSurface: [],
  decomposition: [],
  neverClaim: [],
  operatorOutcomes: [],
};
const FINDINGS: AngleFindings[] = [
  {
    name: "affected-code",
    ok: true,
    text: "surveyed the render path",
    toolUses: [
      { kind: "acceptance-criterion", text: "the section renders", angle: "affected-code" },
    ],
  },
];

function render(
  payload: string,
  budget: RenderBudget,
  channels: { open?: boolean; resolved?: boolean } = {},
) {
  const includeOpen = channels.open ?? true;
  const includeResolved = channels.resolved ?? true;
  const decisions: ResolvedDecision[] = includeResolved
    ? [{ description: payload, resolution: payload, writebackHeading: "Edge cases" }]
    : [];
  return draftSpec(
    "bug",
    "insert replacement patterns verbatim",
    FINDINGS,
    [],
    includeOpen ? [payload] : [],
    [],
    0,
    NO_DIRS,
    includeResolved ? decisions : [],
    includeResolved ? new Map([["Edge cases", [`(gate resolution) ${payload}`]]]) : undefined,
    budget,
  );
}

function openQuestions(body: string): string {
  const start = body.indexOf("## Open Questions");
  const end = body.indexOf("\n## ", start + 1);
  return body.slice(start, end === -1 ? body.length : end);
}

for (const budget of RENDER_BUDGETS) {
  const payload = `payload ${sequences.join(" ")}`;
  const patterned = render(payload, budget);
  const plain = render("plain", budget);
  assert.equal(
    patterned.body.length - plain.body.length,
    4 * (payload.length - "plain".length),
    "only the four rendered item copies contribute to body growth",
  );
  assert.equal(
    patterned.body.split("## Context & motivation").length - 1,
    1,
    "the body is not re-inserted around the Open Questions slot",
  );
  const questions = openQuestions(patterned.body);
  const openBullet = questions
    .split("\n")
    .find((line) => line.startsWith(`- **${payload}** — decision owner: PM`));
  const resolvedBullet = questions
    .split("\n")
    .find((line) => line.startsWith(`- **${payload}** — proposed resolution:`));
  assert.ok(openBullet, "the open-question bullet is present");
  assert.ok(resolvedBullet, "the resolved-decision bullet is present");
  for (const sequence of sequences) {
    assert.ok(patterned.body.includes(sequence), `draftSpec preserves ${JSON.stringify(sequence)}`);
    assert.ok(openBullet.includes(sequence), `open question preserves ${JSON.stringify(sequence)}`);
    assert.ok(
      resolvedBullet.includes(sequence),
      `resolved decision preserves ${JSON.stringify(sequence)}`,
    );
  }
  assert.ok(!patterned.body.includes("- (none)"), "non-empty items remove the placeholder");
  assert.equal(
    (patterned as { compacted?: boolean }).compacted,
    undefined,
    "draftSpec itself does not report compaction",
  );
  for (const channel of [{ open: true, resolved: false }, { open: false, resolved: true }] as const) {
    const oneChannel = render(payload, budget, channel);
    assert.ok(
      !oneChannel.body.includes("- (none)"),
      `a non-empty ${channel.open ? "open-question" : "resolved-decision"} channel removes the placeholder`,
    );
  }
}

// The corrective path builds its own decisions and writeback map at both budgets.
for (const budget of RENDER_BUDGETS) {
  const payload = `payload ${sequences.join(" ")}`;
  const gap: PlanGap = {
    severity: "CRITICAL",
    description: payload,
    resolution: `state ${payload} in the Edge cases section`,
    resolutionType: "concrete",
  };
  let body = "";
  correctiveRedraft([gap], {
    type: "bug",
    descriptor: "insert replacement patterns verbatim",
    findings: FINDINGS,
    inventoryContext: [],
    openQuestions: [payload],
    outOfScope: [],
    depth: 0,
    directives: NO_DIRS,
    chosenBudget: budget,
    setCarried: () => {},
    setTitleBody: (_title, nextBody) => {
      body = nextBody;
    },
  });
  const questions = openQuestions(body);
  for (const sequence of sequences) {
    assert.ok(body.includes(sequence), `corrective re-draft preserves ${JSON.stringify(sequence)}`);
    assert.ok(
      questions.includes(sequence),
      `corrective Open Questions preserves ${JSON.stringify(sequence)}`,
    );
  }
  assert.equal(body.split("## Context & motivation").length - 1, 1);
  assert.ok(!body.includes("- (none)"));
}

// Every caller-supplied sequence is data, including when it names a placeholder.
for (const sequence of sequences) {
  for (const placeholder of ["$ARGUMENTS", "$@", "$1"]) {
    assert.equal(
      expandArgs(placeholder, sequence),
      sequence,
      `${placeholder} inserts ${JSON.stringify(sequence)} verbatim`,
    );
  }
}

// A single pass is important here: replacing $1 after inserting $ARGUMENTS
// must not reinterpret the $1 that is part of the caller's own argument text.
{
  const args = sequences.join(" ");
  const tokens = args.split(/\s+/);
  const body = "$ARGUMENTS\n$@\n$1|$2|$3|$4|$5";
  assert.equal(expandArgs(body, args), `${args}\n${args}\n${tokens.join("|")}`);
  assert.equal(expandArgs("before $ARGUMENTS after", "  "), "before  after");
}

// The source canary also covers this independent replacement sink.
{
  const lever = `tokens ${sequences.join(" ")}`;
  const judged = [
    {
      finding: {
        severity: "HIGH" as const,
        check: "check.sh",
        command: "./check.sh",
        claim: "claim",
      },
      verdict: { proven: false, why: "the undefined bound" },
    },
  ];
  const [row] = rewordNotRun(judged, lever);
  assert.equal(row?.verdict.why, `the ${lever}`);
}

console.log("✓ replacement patterns are inserted verbatim at draftSpec and expandArgs");
