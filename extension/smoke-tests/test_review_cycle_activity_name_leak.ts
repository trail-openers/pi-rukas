#!/usr/bin/env bun
import { strict as assert } from "node:assert";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { parseJUnitCases } from "../src/lean/verify-roster-command.ts";
import { fakeRun } from "./lib/work-lean-verb-fixture.ts";

const parsed = parseJUnitCases(
  '<testsuite><testcase classname="tests/example.test.ts: unexpected token" name="test"><failure>output</failure></testcase></testsuite>',
);
assert.equal(parsed.failed.length, 1);

const run = fakeRun({
  code: 10,
  state: "handed-back",
  steps: [
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 1,
      outcome: {
        kind: "delivered",
        directVerify: {
          verdict: "red",
          reason: "gate output",
          newlyFailing: parsed.failed,
        },
      },
    },
  ],
}).run;
const entry = leanIssueResult(run, 10);
assert.notEqual(entry.mostFrequentFailingCheck, undefined);
assert.equal((entry.mostFrequentFailingCheck?.name ?? "").includes("unexpected token"), false);
