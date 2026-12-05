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
 *   - when the re-draft changes nothing, the block is dropped as before and the ask
 *     is not repeated — once per run, not once per round;
 *   - an operator-authored (OUTCOME) criterion over the bound is the intended
 *     residual: never cut, no block, one disclosure line.
 *
 * The re-draft is intercepted at the seam the gate itself reads
 * (`setPlanRedraft`, plan-driver-seams.ts) and then drives the REAL
 * `correctiveRedraft` when the fake does not answer, so the body the run files is
 * the one the pipeline would have filed.
 */
import { parsePiSpec } from "../src/lean/spec.ts";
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
 * drafter does with the ask: rewrite the bullets, leave them alone, or hand back
 * to the real re-draft.
 */
async function run(opts: {
  context?: string;
  gateReply: string;
  answer: "shortened" | "unchanged";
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
    ctx.setTitleBody(ctx.title ?? DESC, rewriteBullets(bodyOf(ctx), [LONG]));
    ctx.setCarried([]);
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
  assert(
    asks.length === 1 && asks[0].includes(`${PI_SPEC_CRITERION_MAX_CHARS}`),
    `ask: the instruction states the bound from the shared constant (got ${JSON.stringify(asks)})`,
  );
  assert(
    asks.length === 1 && /AC1/.test(asks[0]),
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
}

console.log(`${specExit() === 0 ? "PASS" : "FAIL"} test-plan-criterion-shorten-ask`);
process.exit(specExit());
