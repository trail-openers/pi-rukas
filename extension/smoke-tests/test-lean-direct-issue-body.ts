/**
 * smoke-tests/test-lean-direct-issue-body — the direct builder is shown the issue's own text (#2796).
 *
 * The handler read the issue body and dropped it, so the builder worked from `spec.problem` (clipped to
 * 200 characters on a plan-driver ticket) and the criteria alone. Driven through the production
 * `directOutcome`, with the issue served by the stub forge.
 */
import assert from "node:assert";
import { withEnv } from "./lib/env-scope.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { SOURCE_WRITE } from "./lib/lean-direct-rows.ts";

const DETAIL = "Keep the order of the rows, and log one line when a row is skipped.";
const HEADING = "## The issue";

async function prompt(issueProse?: string): Promise<string> {
  const ran = await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1" }, () =>
    runDirectCase({
      turns: [{ writes: SOURCE_WRITE }],
      directFirst: true,
      ...(issueProse === undefined ? {} : { issueProse }),
    }),
  );
  return ran.prompts[0] ?? "";
}

const shown = await prompt(`\n\n## Context\n\n${DETAIL}\n`);
assert.ok(shown.includes(HEADING), "(1) the brief has the issue section");
assert.ok(shown.includes(DETAIL), "(1) the issue's own text reaches the builder");
assert.ok(
  !/frozen test/i.test(shown.slice(shown.indexOf(HEADING), shown.indexOf("## The acceptance criteria"))),
  "(1) its lead names no frozen test: this seat has none",
);
assert.ok(!/```pi-spec v1/.test(shown), "(1) the spec block is not printed a second time");
console.log("  ✓ the direct builder is shown the issue text");

assert.ok(!(await prompt()).includes(HEADING), "(2) an issue that is only its spec adds no section");
console.log("  ✓ an issue that is only a spec block adds nothing");

console.log("✓ test-lean-direct-issue-body");
