#!/usr/bin/env bun
/** Name-only activity records and the direct gate's red-observation fold. */
import { strict as assert } from "node:assert";
import { observeActivity } from "../src/lean-direct-step.ts";
import {
  activityProblem,
  buildActivity,
  stableActivityName,
  stableCheckName,
} from "../src/lean/activity.ts";

assert.equal(stableCheckName("tests.test_a::test_p[a b]"), "tests.test_a::test_p[a b]");
assert.equal(stableActivityName("build (linux)"), "build (linux)");
assert.equal(stableActivityName("private failure output"), undefined);
assert.equal(
  stableCheckName("tests/example.test.ts: parameterised case"),
  "tests/example.test.ts: parameterised case",
);
for (const prose of [
  "private failure output",
  "✗ tests/example.test.ts failed",
  "tests/example.test.ts: 2 tests failed",
  "/tmp/private.log",
]) {
  assert.equal(stableCheckName(prose), undefined, prose);
}

const valid = { runs: 2, failures: [["tests/example.test.ts"]] };
assert.deepEqual(buildActivity(valid), valid);
assert.deepEqual(buildActivity({ runs: 2, failures: [["build (linux)"]] }), {
  runs: 2,
  failures: [["build (linux)"]],
});
assert.equal(activityProblem(valid), undefined);
assert.equal(buildActivity({ runs: 1, failures: [["private failure output"]] }), undefined);
assert.equal(buildActivity({ runs: 0, failures: [] }), undefined);

const activity = { runs: 1, failures: [] as string[][] };
observeActivity(activity, {
  verdict: "red",
  reason: "private gate output",
  tierRed: { name: "fast", reason: "private tier output" },
  newlyFailing: ["tests/example.test.ts"],
});
assert.deepEqual(activity.failures, [["fast", "tests/example.test.ts"]]);
assert.equal(JSON.stringify(activity).includes("private"), false);
observeActivity(activity, { verdict: "green", reason: "final green" });
assert.equal(activity.failures.length, 1, "a later green does not erase the earlier red");

observeActivity(activity, {
  verdict: "red",
  reason: "private gate output",
  newlyFailing: ["tests/example.test.ts"],
  newlyFailingTruncated: true,
});
assert.equal(activity.incomplete, true);
observeActivity(activity, {
  verdict: "red",
  reason: "private gate output",
  newlyFailing: "not a list" as never,
});
assert.equal(activity.incomplete, true, "a malformed list is not spread into characters");

console.log("lean activity checks passed");
