#!/usr/bin/env bun
/**
 * #2793 — the ONE corrective ask the gap gate makes before a criterion's length
 * drops the whole `pi-spec v1` block.
 *
 * Rows, each of which is red when the ask step is removed (with the step gone the
 * gate makes no re-draft at all for these fixtures — a zero-CRITICAL round is the
 * no-op round the loop deliberately eliminates):
 *
 *   - an angle-derived criterion over {@link PI_SPEC_CRITERION_MAX_CHARS} gets
 *     exactly ONE re-draft whose instruction names the offender and the bound, and
 *     the shortened body then FILES its block;
 *   - the ask is a drafter INSTRUCTION, not an operator decision: it reaches the
 *     re-draft prompt (the fake below records the instruction it was handed) but
 *     the real re-draft's own output must carry no trace of it — neither a filed
 *     `## Open Questions` row nor a carried CRITICAL for round 2. An instruction
 *     the operator cannot act on must not become an open item on their ticket;
 *   - when the re-draft changes nothing, the block is dropped as before and the ask
 *     is not repeated — once per run, not once per round;
 *   - an operator-authored (OUTCOME) criterion over the bound is the intended
 *     residual: never cut, no block, one disclosure line;
 *   - a re-draft that throws ON THE ASK halts with text naming the criterion ask,
 *     not a gate finding that was never returned.
 *
 * The re-draft is intercepted at the seam the gate itself reads
 * (`setPlanRedraft`, plan-driver-seams.ts): the `shortened` rows answer the ask the
 * way a drafter would, and every other row hands the gaps to the REAL
 * `correctiveRedraft`, so what is asserted is the bytes the pipeline itself writes.
 */
import { parsePiSpec } from "../src/lean/spec.ts";
import { correctiveRedraftError } from "../src/plan-driver-halt.ts";
import { readOpenPoints } from "../src/open-points-reader.ts";
import type { CorrectiveRedraftCtx } from "../src/plan-driver-redraft.ts";
import { correctiveRedraft } from "../src/plan-driver-redraft.ts";
import { runPlanPipeline, setPlanDispatch, setPlanRedraft } from "../src/plan-driver.ts";
import {
  PI_SPEC_CRITERION_MAX_CHARS,
  PI_SPEC_HEADING,
  PI_SPEC_OMISSION_PREFIX,
} from "../src/plan-pi-spec.ts";
import type { PlanGap } from "../src/plan-types.ts";
import {
  forgeStub,
  gatePrompts,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  makeDispatchStub,
} from "./plan-test-stubs.ts";
import { assert, specExit } from "./lib/plan-pi-spec-fixture.ts";

installForgeStub();
installOfflineVipuneStub();
installNoPlanCacheStub();

const DESC = "add a pi-spec block that asks the drafter to shorten a long criterion";

/** A criterion comfortably over the bound (the bound plus a long tail). */
const LONG = `the block must carry this criterion whole with every clause kept intact ${"z".repeat(
  PI_SPEC_CRITERION_MAX_CHARS,
)}`;
/** The same criterion rewritten to sit inside the bound. */
const SHORT = "the block carries the criterion whole";

/** Replace the Acceptance criteria section's bullets with `bullets`. */
function rewriteBullets(body: string, bullets: string[]): string {
  const head = "## Acceptance criteria\n\n";
  const at = body.indexOf(head);
  if (at === -1) throw new Error("fixture: no Acceptance criteria section to rewrite");
  const rest = body.slice(at + head.length);
  const end = rest.search(/\n## /);
  return `${body.slice(0, at)}${head}${bullets.map((b) => `- ${b}`).join("\n")}\n${rest.slice(
    end === -1 ? rest.length : end,
  )}`;
}

/**
 * Drive one pipeline run with the re-draft intercepted. `answer` is what the
 * drafter does with the ask: rewrite the bullets, or hand the gaps to the REAL
 * re-draft (the ask's own decision record then travels the production path).
 */
async function run(opts: {
  context?: string;
  gateReply: string;
  answer: "shortened" | "real" | "unchanged";
}): Promise<{ asks: string[]; filed: string; count: number }> {
  forgeStub.created.length = 0;
  forgeStub.mode = "ok";
  forgeStub.existing = null;
  installForgeStub();
  setPlanDispatch(makeDispatchStub(opts.gateReply) as never);
  const asks: string[] = [];
  let count = 0;
  setPlanRedraft((blocking: PlanGap[], ctx: CorrectiveRedraftCtx) => {
    count++;
    asks.push(...blocking.map((g) => `${g.description} ${g.resolution}`));
    if (opts.answer === "shortened") {
      ctx.setTitleBody(ctx.title ?? DESC, rewriteBullets(bodyOf(ctx), [SHORT]));
      ctx.setCarried([]);
      return;
    }
    if (opts.answer === "unchanged") {
      // The drafter ignored the ask: same bytes back, through the REAL re-draft.
      ctx.setTitleBody(ctx.title ?? DESC, rewriteBullets(bodyOf(ctx), [LONG]));
      ctx.setCarried([]);
      return;
    }
    correctiveRedraft(blocking, ctx);
  });
  await runPlanPipeline(
    {} as never,
    {
      descriptor: DESC,
      type: "feature",
      ...(opts.context === undefined ? {} : { context: opts.context }),
    },
    process.cwd(),
  );
  setPlanRedraft(null);
  setPlanDispatch(null);
  return { asks, filed: forgeStub.created[0]?.body ?? "", count };
}

/**
 * The body under review. `CorrectiveRedraftCtx` carries no body — the re-draft
 * rebuilds one from its inputs — so the run's current body is read from what the
 * drafter last rendered into the pipeline, which the stub rebuilds here from the
 * same directives.
 */
function bodyOf(ctx: CorrectiveRedraftCtx): string {
  const ac = ctx.directives.operatorOutcomes.length
    ? ctx.directives.operatorOutcomes
    : [LONG];
  return [
    "## Context & motivation",
    "",
    `Descriptor: ${ctx.descriptor}`,
    "Type: feature",
    "",
    "## Acceptance criteria",
    "",
    ac.map((b) => `- ${b}`).join("\n"),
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

{
  // The ask runs once, names the bound, and the shortened body files its block.
  const { asks, filed, count } = await run({
    context: `Done when:\n- ${LONG}`,
    gateReply: "VERDICT: READY",
    answer: "shortened",
  });
  assert(count === 1, `ask: exactly one corrective re-draft (got ${count})`);
  const ask = asks[0] ?? "";
  assert(
    ask.includes(`${PI_SPEC_CRITERION_MAX_CHARS}`),
    `ask: the instruction states the bound from the shared constant (got ${JSON.stringify(asks)})`,
  );
  assert(
    /AC1/.test(ask),
    `ask: the offending criterion id is named (got ${JSON.stringify(asks)})`,
  );
  assert(
    filed.includes(PI_SPEC_HEADING) && parsePiSpec(filed).ok === true,
    "ask: a shortened criterion means the block files",
  );
  assert(
    !filed.includes(PI_SPEC_OMISSION_PREFIX),
    "ask: a filed block carries no omission line",
  );
}

{
  // The ask is a drafter instruction: driven through the REAL re-draft, the run's
  // output must contain no trace of it — not in the filed body, not in the open
  // points, and not in round 2's carried-CRITICAL list.
  const before = gatePrompts.length;
  const { filed, count } = await run({
    context: `Done when:\n- ${LONG}`,
    gateReply: "VERDICT: READY",
    answer: "real",
  });
  assert(count === 1, `ask leak: exactly one re-draft (got ${count})`);
  assert(
    !filed.includes("Rewrite EVERY acceptance criterion"),
    "ask leak: the instruction the drafter was handed is nowhere in the filed body",
  );
  assert(
    !filed.includes("cannot be carried by the spec block"),
    "ask leak: the ask's gap description is nowhere in the filed body",
  );
  assert(
    readOpenPoints(filed).points.length === 0,
    `ask leak: no open points from the ask (got ${JSON.stringify(readOpenPoints(filed).points)})`,
  );
  const prompts = gatePrompts.slice(before);
  // The ask's GAP (description + resolution) belongs in NO prompt the reviewer is
  // handed. The reviewer's own prompt note (`criterionShortenAsk`) is the separate,
  // operator-facing text the loop prefixes, and the drafter's instruction is the
  // gap's `resolution` — a distinct sentence that must stay in the re-draft path only.
  assert(
    prompts.length >= 1 &&
      prompts.every((p) => !p.includes("cannot be carried by the spec block")),
    `ask leak: no reviewer prompt carries the ask's gap text (rounds: ${prompts.length})`,
  );
  // With no reviewer CRITICAL to verify, the ask's re-draft must not buy a SCOPED
  // VERIFICATION round built on the ask's own text.
  const round2 = prompts.find((p) => p.includes("SCOPED VERIFICATION"));
  assert(
    round2 === undefined || !round2.includes("Rewrite EVERY acceptance criterion"),
    `ask leak: no round's carried-CRITICAL list names the ask instruction (scoped round: ${String(round2 !== undefined)})`,
  );
}

{
  // The drafter ignored the ask: the block is dropped as today, the operator's own
  // bullet is filed verbatim (never cut), and the ask is not repeated.
  const { filed, count } = await run({
    context: `Done when:\n- ${LONG}`,
    gateReply: "VERDICT: READY",
    answer: "unchanged",
  });
  assert(count === 1, `ask: still exactly one re-draft when it changed nothing (got ${count})`);
  assert(
    !filed.includes(PI_SPEC_HEADING) && filed.includes(PI_SPEC_OMISSION_PREFIX),
    "never-cut: an unshortened criterion still drops the whole block with the disclosure line",
  );
  assert(filed.includes(`- ${LONG}`), "never-cut: the operator's bullet is filed verbatim");
  assert(
    filed.includes(`${PI_SPEC_CRITERION_MAX_CHARS}-char bound`),
    "never-cut: the disclosure names the bound the criterion was measured against",
  );
  assert(
    !filed.includes("Rewrite EVERY acceptance criterion"),
    "ask leak (failed ask): a failed ask leaves no instruction in the filed body",
  );
  assert(
    readOpenPoints(filed).points.length === 0,
    `ask leak (failed ask): no open points from the ask (got ${JSON.stringify(readOpenPoints(filed).points)})`,
  );
}

{
  // A re-draft that throws ON THE ASK must not blame a gate finding: no reviewer
  // has run at that point, so the halt names the criterion ask as what failed.
  forgeStub.created.length = 0;
  forgeStub.mode = "ok";
  forgeStub.existing = null;
  installForgeStub();
  const askDescription = `pi-spec criteria AC1 (${LONG.length} chars) cannot be carried by the spec block`;
  setPlanDispatch(makeDispatchStub("VERDICT: READY") as never);
  setPlanRedraft((blocking: PlanGap[]) => {
    if (blocking.some((g) => g.description === askDescription)) {
      throw correctiveRedraftError(
        blocking.map((g) => ({ description: g.description, resolution: g.resolution })),
        [],
        new Error("forced by test on the ask"),
      );
    }
  });
  const r = await runPlanPipeline(
    {} as never,
    { descriptor: DESC, type: "feature", context: `Done when:\n- ${LONG}` },
    process.cwd(),
  );
  setPlanRedraft(null);
  setPlanDispatch(null);
  assert(
    r.filed === false && forgeStub.created.length === 0,
    "ask throw: nothing is filed when the ask's re-draft throws",
  );
  assert(
    (r.filingFailure?.detail ?? "").includes("criterion ask"),
    `ask throw: the halt detail names the criterion ask, not a gate finding (got ${JSON.stringify(r.filingFailure?.detail?.slice(0, 200))})`,
  );
  assert(
    r.spec.includes("criterion ask"),
    "ask throw: the operator-facing spec names the criterion ask as what failed",
  );
}

console.log(`${specExit() === 0 ? "PASS" : "FAIL"} test-plan-criterion-shorten-ask`);
process.exit(specExit());
