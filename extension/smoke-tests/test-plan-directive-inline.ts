#!/usr/bin/env bun
/** Inline acceptance/outcome directives and their pre-dispatch warning. */

import { readFileSync } from "node:fs";
import path from "node:path";
import {
  parseOperatorDirectives,
  parseOperatorDirectivesWithLines,
} from "../src/plan-directives.ts";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { assemblePriorContext } from "../src/plan-prior-context-assembly.ts";
import { type RegisteredPlanTool, registerPlanTool } from "../src/plan-tool.ts";
import { captureWarns } from "./lib/capture-warns.ts";
import { installNoPlanCacheStub, installOfflineVipuneStub } from "./plan-test-stubs.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

function items(actual: string[], expected: string[], label: string): void {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
  );
}

// The colon residual is split only for the two acceptance-authority channels.
{
  const parsed = parseOperatorDirectivesWithLines("ACCEPTANCE CRITERIA: a; b; c");
  items(parsed.directives.acceptanceCriteria, ["a", "b", "c"], "inline AC");
  assert(parsed.consumedLines.join(",") === "0", "one physical heading line consumes one index");
  items(
    parseOperatorDirectives("ACCEPTANCE CRITERIA: a;; b ;").acceptanceCriteria,
    ["a", "b"],
    "empty and whitespace parts are dropped",
  );
  items(
    parseOperatorDirectives("ACCEPTANCE CRITERIA: inline; parts\n- a; b\n- c").acceptanceCriteria,
    ["inline", "parts", "a; b", "c"],
    "inline parts split while bulleted AC remains one item per bullet",
  );
  items(
    parseOperatorDirectives("Done when: a; b; c").operatorOutcomes,
    ["a", "b", "c"],
    "inline outcome",
  );
  items(
    parseOperatorDirectives("PITFALLS: a; b; c").pitfalls,
    ["a; b; c"],
    "other channels keep one colon residual",
  );
}

// A wrapped heading loses its wrapper, not asterisks belonging to the criterion.
items(
  parseOperatorDirectives("**ACCEPTANCE CRITERIA:** a; b; c").acceptanceCriteria,
  ["a", "b", "c"],
  "bold heading",
);
items(
  parseOperatorDirectives("**ACCEPTANCE CRITERIA:**a; b").acceptanceCriteria,
  ["a", "b"],
  "bold heading without a space after the colon",
);
items(
  parseOperatorDirectives("**Done when:** a; b").operatorOutcomes,
  ["a", "b"],
  "bold outcome heading",
);
items(
  parseOperatorDirectives("ACCEPTANCE CRITERIA: **a**; b").acceptanceCriteria,
  ["**a**", "b"],
  "criterion asterisks are preserved",
);
items(
  parseOperatorDirectives("## ACCEPTANCE CRITERIA: #1 fix; b").acceptanceCriteria,
  ["#1 fix", "b"],
  "heading marks do not become criterion content",
);
items(
  parseOperatorDirectives("## ACCEPTANCE CRITERIA: **a**; b").acceptanceCriteria,
  ["**a**", "b"],
  "a prefixed heading preserves criterion asterisks",
);
items(
  parseOperatorDirectives("**ACCEPTANCE CRITERIA**:** a; b").acceptanceCriteria,
  ["a", "b"],
  "bold heading with wrappers on both sides of the colon",
);

// The whole residual is judged as a fence before its parts are filtered.
items(
  parseOperatorDirectives("ACCEPTANCE CRITERIA: a; END\n- b").acceptanceCriteria,
  ["a", "b"],
  "a split END part is not a block fence",
);
items(
  parseOperatorDirectives("ACCEPTANCE CRITERIA: END\n- b").acceptanceCriteria,
  [],
  "a whole END residual still closes the block",
);

// Mid-paragraph keywords stay unconsumed, but the pipeline warns before dispatch.
process.env.PI_ENSEMBLE_FORGE = "none";
process.env.PI_ENSEMBLE_PLAN_CACHE = "0";
installOfflineVipuneStub();
installNoPlanCacheStub();
{
  const warns: string[] = [];
  let warningCountAtFirstDispatch = -1;
  setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
    if (warningCountAtFirstDispatch < 0) warningCountAtFirstDispatch = warns.length;
    const base = { ok: true, toolUses: [], ms: 1, exitCode: 0 };
    if (spec.role === "adversarial-developer") {
      return Promise.resolve({ ...base, role: spec.role, text: "VERDICT: READY" });
    }
    if (spec.prompt.includes("DUPLICATE RISK CHECK")) {
      return Promise.resolve({
        ...base,
        role: "explore",
        text: "DUPLICATE_RISK: none — no overlap",
      });
    }
    return Promise.resolve({
      ...base,
      role: "explore",
      text: "summary",
      toolUses: [
        {
          name: "report_plan_item",
          arguments: { kind: "acceptance-criterion", text: "the tool registers", angle: "x" },
        },
      ],
    });
  }) as never);

  const context = "operator fact\ntext ACCEPTANCE CRITERIA: a; b";
  const parsed = parseOperatorDirectivesWithLines(context);
  items(parsed.directives.acceptanceCriteria, [], "mid-paragraph keyword opens nothing");
  assert(parsed.consumedLines.length === 0, "mid-paragraph keyword consumes no lines");
  await captureWarns("unconsumed acceptance keyword", warns, async () => {
    await runPlanPipeline(
      {} as never,
      {
        descriptor: "fix the plan directive parser in extension/src/plan-directives.ts",
        context,
        type: "bug",
        dryRun: true,
      },
      process.cwd(),
    );
  });
  assert(warns.length === 1, `one unconsumed-keyword warning (got ${warns.length})`);
  assert(warningCountAtFirstDispatch === 1, "warning is present before the first dispatch");
  const warning = warns[0] ?? "";
  assert(
    warning.includes("ACCEPTANCE CRITERIA") &&
      warning.includes("line 1") &&
      warning.includes("chars"),
    `warning names keyword, line index and length (${warning || "missing"})`,
  );
  assert(!warning.includes("text ACCEPTANCE CRITERIA: a; b"), "warning never quotes the line");
}

// The warning seam is type-gated, and consumed block items never warn.
{
  const inv = { memory: [], related: [], errors: [] };
  const alias = "text DONE WHEN: a";
  const aliasWarns: string[] = [];
  await captureWarns("unconsumed acceptance keyword", aliasWarns, async () => {
    assemblePriorContext(alias, inv, undefined, "feature");
  });
  assert(aliasWarns.length === 1, "feature outcome-alias prose warns once");

  const multipleWarns: string[] = [];
  const multiple = "text ACCEPTANCE is a keyword\ntext DONE WHEN: b";
  await captureWarns("unconsumed acceptance keyword", multipleWarns, async () => {
    assemblePriorContext(multiple, inv, undefined, "bug");
  });
  assert(
    multipleWarns.length === 2 &&
      multipleWarns[0]?.includes("ACCEPTANCE") === true &&
      multipleWarns[0]?.includes("line 0") === true &&
      multipleWarns[1]?.includes("DONE WHEN") === true &&
      multipleWarns[1]?.includes("line 1") === true,
    "each unconsumed line warns once, including a bare ACCEPTANCE alias",
  );

  const cacheWarns: string[] = [];
  await captureWarns("unconsumed acceptance keyword", cacheWarns, async () => {
    assemblePriorContext(alias, inv);
  });
  assert(cacheWarns.length === 0, "cache-style assembly does not emit the pipeline warning");

  const consumed = "ACCEPTANCE CRITERIA:\n- a\ntext ACCEPTANCE CRITERIA: b";
  const consumedWarns: string[] = [];
  await captureWarns("unconsumed acceptance keyword", consumedWarns, async () => {
    assemblePriorContext(consumed, inv, undefined, "bug");
  });
  assert(consumedWarns.length === 0, "a keyword consumed as an open-block item does not warn");
}

// The public tool description and the operator documentation state the grammar.
{
  const registered: RegisteredPlanTool[] = [];
  registerPlanTool({ registerTool: (def: RegisteredPlanTool) => registered.push(def) } as never);
  const context = registered[0]?.parameters.properties?.context as
    | { description?: string }
    | undefined;
  const root = path.resolve(import.meta.dirname, "..", "..");
  const surfaces: [string, string][] = [
    ["start tool", context?.description ?? ""],
    ["headless", readFileSync(path.join(root, "docs", "headless.md"), "utf8")],
    ["PM doctrine", readFileSync(path.join(root, "agents-base", "project-manager.md"), "utf8")],
  ];
  for (const [name, text] of surfaces) {
    assert(
      text.includes("the heading must start its own line") &&
        text.includes("semicolons split the colon line"),
      `${name} states line anchoring and semicolon splitting`,
    );
  }
}

setPlanDispatch(null);
console.log(`\nexit ${exit}`);
process.exit(exit);
