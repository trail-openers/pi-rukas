#!/usr/bin/env bun
/**
 * #2793 — the ONE corrective ask the gap gate makes before a criterion's length
 * drops the whole `pi-spec v1` block.
 *
 * Which offenders the ask may name is the whole rule, and it comes from the survey
 * of how an over-long bullet can exist at all: an angle-reported criterion is clipped
 * to the render budget's 400 chars by `draftSpec`, so it can never pass the 500-char
 * bound. The only bullets that can offend are
 *
 *   - an OPERATOR bullet (a typed ACCEPTANCE CRITERIA directive or a `Done when:`
 *     OUTCOME block, pooled by `operatorAcSource`) — authority, rendered verbatim,
 *     and the re-draft prompt forbids rewriting operator text, so the ask can only
 *     fail: zero re-drafts, block dropped with its disclosure line, bullet filed
 *     whole;
 *   - a GATE WRITEBACK splice — a reviewer's resolution over the bound, carrying
 *     `GATE_RESOLUTION_MARKER` and re-applied from the writeback map on every round,
 *     so a re-draft reproduces it byte for byte. Also zero re-drafts.
 *
 * So the ask names only offenders that are neither, and where none remain there is
 * no ask: the loop dispatches its reviewer with no note above it and the re-draft
 * seam is never entered.
 *
 * The ask is a drafter INSTRUCTION (`PlanGap.driverInstruction`), never an operator
 * decision: its text reaches the re-draft prompt and nothing else. Rows assert it
 * appears in no rendered body, no open points, and no round's carried-CRITICAL list.
 *
 * A re-draft that throws ON THE ASK halts with text naming the criterion ask, not a
 * gate finding no reviewer ever returned (the ask runs before the first dispatch).
 */
import type { AngleFindings } from "../src/plan-findings.ts";
import { runGate } from "../src/plan-driver-gate.ts";
import type { GateCriterionAsk } from "../src/plan-driver-gate.ts";
import { correctiveRedraftError } from "../src/plan-driver-halt.ts";
import {
  criterionShortenInstruction,
  drafterRenderedOffenders,
  shortenCriterionGap,
} from "../src/plan-criterion-shorten-prompt.ts";
import type { CorrectiveRedraftCtx } from "../src/plan-driver-redraft.ts";
import { readOpenPoints } from "../src/open-points-reader.ts";
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_HEADING,
  PI_SPEC_OMISSION_PREFIX,
} from "../src/plan-pi-spec.ts";
import type { OperatorDirectives } from "../src/plan-directives.ts";
import { operatorAcSource } from "../src/plan-validate.ts";
import type { PlanGap } from "../src/plan-types.ts";
import type { ResolvedDecision } from "../src/plan-writeback.ts";
import {
  GATE_RESOLUTION_MARKER,
  buildResolvedDecisions,
  renderOpenQuestions,
} from "../src/plan-writeback.ts";
import { assert, specExit } from "./lib/plan-pi-spec-fixture.ts";

const DESC = "add a pi-spec block that asks the drafter to shorten a long criterion";
/** One criterion over the bound the block cannot carry. */
const LONG = `the block must carry this criterion whole with every clause kept intact ${"z".repeat(
  PI_SPEC_CRITERION_MAX_CHARS,
)}`;
/** The same criterion rewritten to sit inside the bound. */
const SHORT = "the block carries the criterion whole";
/** A gate writeback bullet over the bound — re-spliced, never the drafter's to cut. */
const SPLICED = `${GATE_RESOLUTION_MARKER}the resolution the gate spliced over the bound ${"y".repeat(
  PI_SPEC_CRITERION_MAX_CHARS,
)}`;

const NO_DIRS: OperatorDirectives = {
  acceptanceCriteria: [],
  pitfalls: [],
  outOfScope: [],
  neverClaim: [],
  operatorOutcomes: [],
};
const FINDINGS: AngleFindings[] = [
  { name: "test-surface", ok: true, text: "s", toolUses: [] },
];

/** A body whose Acceptance criteria section carries exactly `bullets`. */
function bodyWith(bullets: string[]): string {
  return [
    "## Context & motivation",
    "",
    `Descriptor: ${DESC}`,
    "Type: feature",
    "",
    "## Acceptance criteria",
    "",
    ...bullets.map((b) => `- ${b}`),
    "",
    "## References",
    "",
    "- references/plan.md",
    "",
    "## Test surface",
    "",
    "- extension/src/plan-pi-spec.ts",
    "",
    "## Edge cases & pitfalls",
    "",
    "- none",
    "",
    "## Open Questions",
    "",
    "- (none)",
    "",
    "## Out of scope",
    "",
    "- nothing else",
    "",
  ].join("\n");
}

/** The operator directives whose typed bullets are `bullets` (OUTCOME channel). */
function outcomeDirs(bullets: string[]): OperatorDirectives {
  return { ...NO_DIRS, operatorOutcomes: bullets };
}

/** One gate round that replies READY and files nothing. */
function readyGate() {
  return (async () => ({
    ok: true,
    text: "VERDICT: READY",
    toolUses: [],
    ms: 1,
    exitCode: 0,
  })) as never;
}

/**
 * Drive `runGate` over one body with the re-draft intercepted at the seam the gate
 * itself reads. Returns the re-draft calls (their gaps), the reviewer prompts, the
 * resulting body, and the halt when the re-draft threw.
 */
async function gateRun(opts: {
  bullets: string[];
  directives?: OperatorDirectives;
  /** What the intercepted re-draft does with the gaps it is handed. */
  answer?: (blocking: PlanGap[], ctx: CorrectiveRedraftCtx) => void;
  /** Reply the reviewer gives the round after a corrective re-draft. */
  gateReply?: string;
}): Promise<{
  asks: string[][];
  prompts: string[];
  body: string;
  halted: boolean;
  from?: string;
  /** What the last re-draft told the gate it was carrying into round 2. */
  carried: unknown[];
}> {
  let body = bodyWith(opts.bullets);
  const asks: string[][] = [];
  const prompts: string[] = [];
  let carried: unknown[] = [];
  const result = await runGate({
    dispatch: ((_pi: unknown, spec: { prompt: string }) => {
      prompts.push(spec.prompt);
      return Promise.resolve({
        ok: true,
        text: opts.gateReply ?? "VERDICT: READY",
        toolUses: [],
        ms: 1,
        exitCode: 0,
      } as never);
    }) as never,
    pi: { sendUserMessage: () => undefined, emit: () => undefined } as never,
    repoRoot: process.cwd(),
    type: "feature",
    descriptor: DESC,
    findings: FINDINGS,
    inventoryContext: [],
    directives: opts.directives ?? NO_DIRS,
    openQuestions: [],
    outOfScope: [],
    depth: 0,
    chosenBudget: { maxItemsPerSection: 20, itemClipChars: 400 },
    priorContext: [],
    settled: [],
    timed: (_label, fn) => fn(),
    getBody: () => body,
    setTitleBody: (_title, next) => {
      body = next;
    },
    correctiveRedraft: (blocking: PlanGap[], ctx: CorrectiveRedraftCtx) => {
      asks.push(blocking.map((g) => `${g.description} ${g.resolution}`));
      carried = [];
      (opts.answer ?? ((_b, c) => c.setCarried([])))(blocking, {
        ...ctx,
        setCarried: (c) => {
          carried = c;
        },
      });
    },
  } as never);
  return {
    asks,
    prompts,
    body,
    carried,
    halted: result.halted,
    ...("from" in result && result.from ? { from: result.from } : {}),
  };
}

// ---------------------------------------------------------------- the classifier

{
  // An operator bullet is never asked about: neither typed channel, matched on the
  // bullet's own normalised text, and a splice by its marker.
  const cases: [string, string[], OperatorDirectives][] = [
    ["outcome", [LONG], outcomeDirs([LONG])],
    ["criteria", [LONG], { ...NO_DIRS, acceptanceCriteria: [LONG] }],
    ["spliced", [SHORT, SPLICED], NO_DIRS],
  ];
  for (const [name, bullets, dirs] of cases) {
    const body = bodyWith(bullets);
    const askable = drafterRenderedOffenders(body, operatorAcSource(dirs));
    assert(
      askable.length === 0,
      `${name}: an untouchable over-long bullet is never askable (got ${JSON.stringify(
        askable.map((o) => o.id),
      )})`,
    );
  }
}

{
  // Mixed: the drafter's own offender stays askable, the operator's and the splice
  // do not, and the ids the ask names are the drafter's alone.
  const body = bodyWith([LONG, SHORT, SPLICED]);
  const dirs = outcomeDirs([SHORT, SPLICED]);
  const askable = drafterRenderedOffenders(body, operatorAcSource(dirs));
  assert(
    askable.map((o) => o.id).join(",") === "AC1",
    `mixed: only the drafter's bullet is askable (got ${JSON.stringify(askable.map((o) => o.id))})`,
  );
}

// ------------------------------------------------------------------ no-ask rows

for (const [name, bullets, dirs] of [
  ["outcome", [LONG], outcomeDirs([LONG])] as const,
  ["criteria", [LONG], { ...NO_DIRS, acceptanceCriteria: [LONG] } as OperatorDirectives] as const,
  ["spliced", [SHORT, SPLICED], NO_DIRS] as const,
]) {
  const { asks, prompts } = await gateRun({ bullets, directives: dirs });
  assert(
    asks.length === 0,
    `${name}: an over-long ${name} bullet costs no re-draft (got ${asks.length})`,
  );
  assert(
    prompts.length > 0 && prompts.every((p) => !p.includes("CRITERION LENGTH")),
    `${name}: the reviewer prompt carries no criterion-ask note`,
  );
}

// ------------------------------------------------- the ask, and what it may leak

{
  // A bullet the drafter wrote (not an operator line, not a splice) earns exactly
  // one ask, whose instruction names the offender's id and states the bound from the
  // shared constant.
  const { asks, prompts, carried } = await gateRun({
    bullets: [LONG],
    answer: (blocking, ctx) => {
      // A drafter that answers the ask carries NOTHING into round 2: the ask's gap is
      // the driver's instruction, not a CRITICAL a later round must verify.
      ctx.setCarried(
        blocking.filter((g) => !g.driverInstruction).map((g) => ({ gap: g, applied: true })),
      );
      ctx.setTitleBody(DESC, bodyWith([SHORT]));
    },
    gateReply: "VERDICT: READY",
  });
  assert(asks.length === 1, `ask: exactly one re-draft for the drafter's own bullet (got ${asks.length})`);
  const ask = asks[0]?.[0] ?? "";
  assert(
    ask.includes(`AC1 (${LONG.length} chars)`),
    `ask: the offending criterion id and length are named (got ${JSON.stringify(ask)})`,
  );
  assert(
    ask.includes(`${PI_SPEC_CRITERION_MAX_CHARS} characters`),
    "ask: the instruction states the bound from the shared constant",
  );
  assert(
    prompts.some((p) => p.includes("CRITERION LENGTH")),
    "ask: the note above the spec tells the reviewer the block's length was asked about",
  );
  assert(
    carried.length === 0,
    `ask: the instruction is never carried as a CRITICAL into the next round (got ${JSON.stringify(carried)})`,
  );
  assert(
    criterionShortenInstruction([{ id: "AC1", length: LONG.length }]).includes(
      "operator-authored criterion",
    ) === false,
    "ask: the drafter's instruction carries no operator-authority wording",
  );
}

{
  // The ask is an INSTRUCTION, so none of it may file. The gap goes through the real
  // record builder and the real open-questions renderer: no decision record, no
  // section writeback, no open point.
  const gap = shortenCriterionGap([{ id: "AC1", length: LONG.length }]);
  const { decisions, writebackMap } = buildResolvedDecisions([gap], "feature");
  assert(decisions.length === 0, "ask leak: the instruction becomes no decision record");
  assert(writebackMap.size === 0, "ask leak: the instruction becomes no section writeback");
  const rendered = renderOpenQuestions([], [
    {
      description: gap.description,
      resolution: gap.resolution,
      driverInstruction: true,
    } as ResolvedDecision,
  ]);
  assert(
    rendered === "- (none)" && !rendered.includes("Rewrite EVERY"),
    `ask leak: the instruction renders as no open question (got ${JSON.stringify(rendered)})`,
  );
  const ordinary = buildResolvedDecisions(
    [
      {
        severity: "CRITICAL",
        description: "a real reviewer finding",
        resolution: "state the behaviour the criterion must show",
        resolutionType: "concrete",
      },
    ],
    "feature",
  );
  assert(
    ordinary.decisions.length === 1,
    "ask leak: a real gap still becomes its record (the filter is the marker, not the shape)",
  );
}

{
  // A body whose only offender is untouchable files without the block, with the
  // disclosure line, and with the operator's bullet whole — the pre-ask behaviour,
  // at zero cost.
  const { body } = await gateRun({ bullets: [LONG], directives: outcomeDirs([LONG]) });
  assert(body.includes(`- ${LONG}`), "never-cut: the operator's bullet stays whole in the body");
}

// ------------------------------------------------------- a throw ON the ask

{
  // The ask runs BEFORE the first reviewer dispatch, so a re-draft that throws there
  // must not be reported as a corrective that failed on a gate finding.
  const thrown = correctiveRedraftError(
    [{ description: "pi-spec criteria AC1 cannot be carried", resolution: "Rewrite EVERY…" }],
    [{ applied: false, heading: "Acceptance criteria" }],
    new Error("draftSpec threw"),
  );
  const { halted, from, asks, prompts } = await gateRun({
    bullets: [LONG],
    answer: () => {
      throw thrown;
    },
  });
  assert(halted, "ask throw: the run halts when the ask's re-draft throws");
  assert(from === "criterion-ask", `ask throw: the halt is tagged as the ask's (got ${from})`);
  assert(asks.length === 1, "ask throw: the ask was the only re-draft attempted");
  // The throw is absorbed by the gate's catch, so the loop still runs its round —
  // what the halt must get right is the CAUSE, which `from` carries.
  assert(prompts.length === 1, `ask throw: the loop still reviewed once (got ${prompts.length})`);
}

console.log(`\n${specExit() === 0 ? "PASS" : "FAIL"} test-plan-criterion-shorten-ask`);
process.exit(specExit());
