#!/usr/bin/env bun
/**
 * test-lean-direct-parts-rule — the developer's brief asks for one test per part of each criterion.
 *
 *  - (BRIEF) the developer's brief and the finisher's brief both carry the rule: split each criterion
 *    into its parts, one test per part that fails if that part alone were missing or wrong, with data
 *    that shows the difference;
 *  - (PLAIN) the rule gives no example: an example is copied, and the copy is not the issue's part.
 */
import {
  DIRECT_TESTS_RULE,
  directFinisherPrompt,
  directPrompt,
} from "../src/lean-direct-prompt.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const RULE =
  "For each acceptance criterion, split it into its parts, and write one test for each part that fails if that part alone were missing or wrong, with data that shows the difference.";

const opts = {
  issue: 7,
  worktree: "/tmp/wt",
  spec: {
    problem: "add() adds",
    criteria: [{ id: "AC1", text: "adds two numbers", verify: "test" as const }],
    size: "S" as const,
  },
};

// (BRIEF) both developer children read the rule.
for (const [name, brief] of [
  ["developer", directPrompt(opts)],
  ["finisher", directFinisherPrompt(opts)],
] as const)
  assert(brief.includes(RULE), `(BRIEF) the ${name}'s brief asks for one test per part`);

// (PLAIN) no example rides the rule.
assert(
  DIRECT_TESTS_RULE.includes(RULE) &&
    !/\b(?:e\.g\.|for example|for instance|such as)/i.test(DIRECT_TESTS_RULE),
  `(PLAIN) the tests rule carries the parts sentence and no example (${DIRECT_TESTS_RULE})`,
);

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-parts-rule");
