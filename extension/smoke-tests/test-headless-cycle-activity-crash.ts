#!/usr/bin/env bun
/** Crash-projection coverage for the cycle activity fields (#3295). */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { projectIssueFromRecords } from "../src/headless/lean-crash-projection.ts";
import { createRun } from "../src/lean/state.ts";
import { makeAssert } from "./headless-verb-harness.ts";

const { assert, state } = makeAssert();

// The crash projection is another host surface: it must carry the same activity
// fields from a readable, non-terminal lean record.
{
  const root = mkdtempSync(path.join(tmpdir(), "cycle-activity-crash-"));
  try {
    mkdirSync(path.join(root, ".pi", "lean-state"), { recursive: true });
    const run = createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: "feedbeef1234567890feedbeef1234567890abcd",
      branch: "feature/issue-7-thing",
    });
    run.state = "direct";
    run.steps = [
      {
        key: "7:direct:0",
        state: "direct",
        startedAt: 1,
        endedAt: 2,
        outcome: {
          kind: "delivered",
          directVerify: {
            verdict: "red",
            verifiedHead: "feedbeef1234567890feedbeef1234567890abcd",
            reason: "private direct output",
            newlyFailing: ["tests/example.test.ts"],
          },
          activity: { runs: 1, failures: [["tests/example.test.ts"]] },
        },
      },
      { key: "7:direct:1", state: "direct", startedAt: 3 },
    ];
    writeFileSync(path.join(root, ".pi", "lean-state", "7.json"), JSON.stringify(run));
    const projected = await projectIssueFromRecords(root, 7);
    assert(
      JSON.stringify(projected.entry.roundsPerStep) === JSON.stringify({ direct: 2 }),
      `a crashed cycle keeps repeated-step activity (got ${JSON.stringify(projected.entry.roundsPerStep)})`,
    );
    assert(
      JSON.stringify(projected.entry.mostFrequentFailingCheck) ===
        JSON.stringify({ name: "tests/example.test.ts", count: 1 }),
      `a crashed cycle keeps the stable failing name (got ${JSON.stringify(projected.entry.mostFrequentFailingCheck)})`,
    );
    assert(
      !JSON.stringify(projected.entry.mostFrequentFailingCheck ?? null).includes("private"),
      "the crash projection does not publish the failure reason",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

process.exit(state.exit);
