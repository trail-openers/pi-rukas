#!/usr/bin/env bun
/** Regression coverage for readable plan titles and the filing refusal seam. */

import { rm } from "node:fs/promises";
import { fileIssue, setPlanForge } from "../src/plan-filing.ts";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { isStubTitle, planTitle } from "../src/plan-types.ts";
import type { Forge } from "../src/forge.ts";
import {
  FILING_ROOT,
  GAP_HIGH,
  forgeStub,
  installCountingDispatch,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
} from "./plan-test-stubs.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// The field descriptors must not survive as clipped or unclosed titles.
{
  const temp = planTitle(
    "pi-rukas leaves its per-run temp directories (lean-build-*, lean",
    "bug",
  );
  assert(
    temp === "Bug: pi-rukas leaves its per-run temp directories",
    `unclosed parenthesis is removed with its fragment (got ${JSON.stringify(temp)})`,
  );
  const merge = planTitle(
    "Every merge path in pi-rukas (the /work driver's merged step",
    "feature",
  );
  assert(
    merge === "feat: Every merge path in pi-rukas",
    `the second clipped field descriptor is readable (got ${JSON.stringify(merge)})`,
  );
  const env = planTitle(
    "With PI_ENSEMBLE_LEAN_ISSUE_PROSE=0, lean's specify, challenge and more",
    "bug",
  );
  assert(
    env === "Bug: With PI_ENSEMBLE_LEAN_ISSUE_PROSE=0, lean's specify, challenge",
    `the 72-character cut backs off at a space and strips one connector (got ${JSON.stringify(env)})`,
  );
  const colon = planTitle("fix the parser: retry transient failures", "bug");
  assert(colon === "Bug: fix the parser", `the first colon clause wins (got ${JSON.stringify(colon)})`);
  const dash = planTitle("repair the parser -", "bug");
  assert(dash === "Bug: repair the parser", `a dangling dash is removed (got ${JSON.stringify(dash)})`);
}

// Clauses, existing prefixes, balanced markup, and the total budget.
{
  const clause = planTitle(
    "add a start_plan_driver tool for the plan pipeline; it should gate issue creation",
    "feature",
  );
  assert(
    clause === "feat: add a start_plan_driver tool for the plan pipeline",
    `the first clause wins (got ${JSON.stringify(clause)})`,
  );
  const prefixed = planTitle("fix(work): the queue halts", "feature");
  assert(
    prefixed === "feat: the queue halts",
    `a conventional prefix is stripped before the plan prefix is added (got ${JSON.stringify(prefixed)})`,
  );
  assert(
    planTitle("fix(work)!: the queue halts", "feature") === "feat: the queue halts",
    "a breaking conventional prefix is stripped too",
  );
  const doubled = planTitle("Bug: Bug: the driver leaves temp dirs", "bug");
  assert(
    doubled === "Bug: the driver leaves temp dirs",
    `a leading plan prefix is never doubled (got ${JSON.stringify(doubled)})`,
  );
  const markup = planTitle("fix `retry` handling (with backoff)", "bug");
  assert(
    markup === "Bug: fix `retry` handling (with backoff)",
    `balanced backticks and parentheses survive (got ${JSON.stringify(markup)})`,
  );
  const unclosed = planTitle("repair `retry helper and timeout", "bug");
  assert(
    unclosed === "Bug: repair",
    `an unclosed backtick removes its fragment (got ${JSON.stringify(unclosed)})`,
  );
  const long = planTitle(
    "Make report_workstream accept a planner's call when one workstream is malformed. Today one bad row refuses the whole call.",
    "bug",
  );
  assert(
    long === "Bug: Make report_workstream accept a planner's call when one workstream",
    `a long first sentence is capped at 72 including the prefix (got ${JSON.stringify(long)})`,
  );
  assert(long.length <= 72 && !long.includes("…"), "the long title is bounded without an ellipsis");
}

// The shared predicate recognises every type word after prefix/punctuation trimming.
{
  for (const title of [
    "Bug: Bug",
    "feat: Feature",
    "chore: Chore",
    "fix: FIX!",
    "feat: feat",
    "spike: spike",
    "research: Research",
    "EPIC: epic",
    "Bug: —bug—",
    "fix: _fix_",
    "Bug:",
    "Bug: !!!",
  ]) {
    assert(isStubTitle(title) === true, `stub predicate refuses ${JSON.stringify(title)}`);
  }
  assert(
    isStubTitle("Bug: the parser drops a row") === false,
    "a real description is not a stub",
  );
}

// fileIssue is the last-mile refusal, before even resolving the forge.
{
  const created: string[] = [];
  let resolves = 0;
  const forge = {
    issueCreate: (title: string) => {
      created.push(title);
      return Promise.resolve({ url: "https://github.com/test/test/issues/1", number: 1 });
    },
  } as unknown as Forge;
  const result = await fileIssue(
    await FILING_ROOT,
    "Bug: Bug",
    "body",
    async () => {
      resolves++;
      return forge;
    },
    {},
    "Bug",
  );
  assert(result.failure?.reason === "stub-title", "a stub title gets the stub-title failure");
  assert(
    result.failure?.detail?.includes("Bug") === true,
    "the refusal detail names the descriptor",
  );
  for (const [title, descriptor] of [
    ["feat: Feature", "Feature"],
    ["chore: Chore", "Chore"],
  ] as const) {
    const refused = await fileIssue(
      await FILING_ROOT,
      title,
      "body",
      async () => forge,
      {},
      descriptor,
    );
    assert(
      refused.failure?.reason === "stub-title" && refused.failure.detail?.includes(descriptor),
      `${descriptor} is refused at the filing seam`,
    );
  }
  assert(created.length === 0 && resolves === 0, "the refusal happens before forge resolution/create");
}

// Drive the real pipeline and assert the exact title bytes at the forge seam.
installForgeStub();
installOfflineVipuneStub();
installNoPlanCacheStub();
installCountingDispatch(GAP_HIGH);
{
  forgeStub.created.length = 0;
  const result = await runPlanPipeline(
    {} as never,
    { descriptor: "fix the retry helper so transient failures are retried", type: "bug" },
    await FILING_ROOT,
  );
  assert(result.filed === true, "a readable descriptor files");
  assert(
    forgeStub.created[0]?.title === "Bug: fix the retry helper so transient failures are retried",
    `the forge receives the readable title (got ${JSON.stringify(forgeStub.created[0]?.title)})`,
  );
}
{
  forgeStub.created.length = 0;
  const result = await runPlanPipeline(
    {} as never,
    {
      descriptor: "pi-rukas leaves its per-run temp directories (lean-build-*, lean",
      type: "bug",
    },
    await FILING_ROOT,
  );
  assert(result.filed === true, "a clipped field descriptor files");
  assert(
    forgeStub.created[0]?.title === "Bug: pi-rukas leaves its per-run temp directories",
    `the forge receives the derived field title (got ${JSON.stringify(forgeStub.created[0]?.title)})`,
  );
}
{
  forgeStub.created.length = 0;
  const result = await runPlanPipeline(
    {} as never,
    {
      descriptor: "Bug",
      type: "bug",
      context: "ACCEPTANCE CRITERIA:\n- the retry path is covered",
    },
    await FILING_ROOT,
  );
  assert(result.filingFailure?.reason === "stub-title", "the pipeline refuses a stub descriptor");
  assert(forgeStub.created.length === 0, "the stub pipeline leaves the forge empty");
}
{
  forgeStub.created.length = 0;
  const result = await runPlanPipeline(
    {} as never,
    { descriptor: "Bug", type: "bug" },
    await FILING_ROOT,
  );
  assert(
    result.filingFailure?.reason === "stub-title",
    `a stub descriptor is refused before the generic precheck (got ${result.filingFailure?.reason})`,
  );
  assert(forgeStub.created.length === 0, "the uncontextualized stub leaves the forge empty");
}

setPlanDispatch(null);
setPlanForge(null);
await rm(await FILING_ROOT, { recursive: true, force: true });
process.exit(exit);
