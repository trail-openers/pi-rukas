#!/usr/bin/env bun
/** The cycle result's repetition and failing-check signals (#3295). */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HEADLESS_FEATURES } from "../src/headless/capabilities.ts";
import { projectIssueFromRecords } from "../src/headless/lean-crash-projection.ts";
import { createRun } from "../src/lean/state.ts";
import { makeAssert } from "./headless-verb-harness.ts";
import { fakeRun, step, verbRun } from "./lib/work-lean-verb-fixture.ts";

const { assert, state } = makeAssert();

assert(HEADLESS_FEATURES.cycleActivity === true, "cycle activity is discoverable through capabilities");

function issue(doc: Record<string, unknown>): Record<string, unknown> | undefined {
  const issues = doc.issues as Record<string, unknown>[] | undefined;
  return Array.isArray(issues) ? issues[0] : undefined;
}

// Repeated visits are counted by their stable step names, and each red gate
// contributes its recorded check names rather than its prose.
{
  const r = await verbRun(["7"], async () => ({
    summary: "work-lean #7: handed-back (exit 10) — checks failed",
    result: fakeRun({
      code: 10,
      state: "handed-back",
      steps: [
        step("direct", { kind: "delivered" }),
        step("direct", { kind: "delivered" }),
        step("review", { kind: "done" }),
        step("review", { kind: "done" }),
        step("ci", {
          kind: "red",
          reason: "a log line that must not be published",
          red: { tiers: ["full"], criteria: [] },
        }),
        step("ci", {
          kind: "red",
          reason: "another log line",
          red: { tiers: ["full"], criteria: [] },
        }),
        step("ci", {
          kind: "red",
          reason: "a different failure",
          red: { tiers: ["fast"], criteria: [] },
        }),
      ],
    }),
  }));
  const entry = issue(r.doc);
  assert(
    JSON.stringify(entry?.roundsPerStep) ===
      JSON.stringify({ direct: 2, review: 2, ci: 3 }),
    `roundsPerStep reports every repeated step exactly (got ${JSON.stringify(entry?.roundsPerStep)})`,
  );
  assert(
    JSON.stringify(entry?.mostFrequentFailingCheck) ===
      JSON.stringify({ name: "full", count: 2 }),
    `the most frequent failing check has only its stable name and count (got ${JSON.stringify(entry?.mostFrequentFailingCheck)})`,
  );
  assert(
    !JSON.stringify(entry?.mostFrequentFailingCheck ?? null).includes("log line"),
    "check output and reason prose stay out of the result field",
  );
}

// A quiet cycle has no zero-valued placeholders.
{
  const r = await verbRun(["7"], async () => ({
    summary: "work-lean #7: landed (exit 0)",
    result: fakeRun({
      code: 0,
      state: "landed",
      steps: [step("direct", { kind: "delivered" }), step("ci", { kind: "green" })],
    }),
  }));
  const entry = issue(r.doc);
  assert(entry?.roundsPerStep === undefined, "roundsPerStep is omitted without a repeated step");
  assert(
    entry?.mostFrequentFailingCheck === undefined,
    "mostFrequentFailingCheck is omitted without a failing check",
  );
}

// A red without a tier/criterion attribution still has a stable gate name;
// direct-gate test names are names too, never their output.
{
  const r = await verbRun(["7"], async () => ({
    summary: "work-lean #7: handed-back (exit 10)",
    result: fakeRun({
      code: 10,
      state: "handed-back",
      steps: [
        step("ci", { kind: "red", reason: "private failure output" }),
        step("direct", {
          kind: "delivered",
          directVerify: {
            verdict: "red",
            reason: "private direct output",
            tierRed: { name: "fast", reason: "private tier output" },
            newlyFailing: ["tests/example.test.ts"],
          },
        }),
      ],
    }),
  }));
  const entry = issue(r.doc);
  assert(
    JSON.stringify(entry?.mostFrequentFailingCheck) ===
      JSON.stringify({ name: "ci", count: 1 }),
    `an unattributed red gate falls back to its stable step name (got ${JSON.stringify(entry?.mostFrequentFailingCheck)})`,
  );
  assert(
    !JSON.stringify(entry?.mostFrequentFailingCheck ?? null).includes("private"),
    "neither gate nor test output leaks into the field",
  );
}

// Direct-gate failures use the same name-only fold, across repeated visits.
{
  const direct = step("direct", {
    kind: "delivered",
    directVerify: {
      verdict: "red",
      reason: "private direct output",
      newlyFailing: ["tests/example.test.ts"],
    },
  });
  const r = await verbRun(["7"], async () => ({
    summary: "work-lean #7: handed-back (exit 10)",
    result: fakeRun({
      code: 10,
      state: "handed-back",
      steps: [direct, direct, step("ci", { kind: "red", red: { tiers: ["full"], criteria: [] } })],
    }),
  }));
  const entry = issue(r.doc);
  assert(
    JSON.stringify(entry?.mostFrequentFailingCheck) ===
      JSON.stringify({ name: "tests/example.test.ts", count: 2 }),
    `direct-gate failures are counted by stable test name (got ${JSON.stringify(entry?.mostFrequentFailingCheck)})`,
  );
  assert(
    JSON.stringify(entry?.roundsPerStep) === JSON.stringify({ direct: 2 }),
    `the direct visits are counted without inventing a one-run CI entry`,
  );
}

// An excused green still records real head failures; only their stable names
// are projected, never the command or base metadata.
{
  const excused = {
    full: {
      cmd: "private command output",
      names: ["tests/existing.test.ts"],
      total: 1,
      baseSha: "feedbeef1234567890feedbeef1234567890abcd",
    },
  };
  const r = await verbRun(["7"], async () => ({
    summary: "work-lean #7: landed (exit 0)",
    result: fakeRun({
      code: 0,
      state: "landed",
      steps: [
        step("ci", { kind: "green", preexistingFailures: excused }),
        step("ci", { kind: "green", preexistingFailures: excused }),
      ],
    }),
  }));
  const entry = issue(r.doc);
  assert(
    JSON.stringify(entry?.mostFrequentFailingCheck) ===
      JSON.stringify({ name: "full", count: 2 }),
    `excused head failures are counted by their stable tier name (got ${JSON.stringify(entry?.mostFrequentFailingCheck)})`,
  );
  assert(
    !JSON.stringify(entry?.mostFrequentFailingCheck ?? null).includes("private command"),
    "an excused check's command is not published",
  );
}

// Acceptance-criterion ids are not check names. A red gate contributes its
// tier(s), never the criterion ids those checks answer for.
{
  const r = await verbRun(["7"], async () => ({
    summary: "work-lean #7: handed-back (exit 10)",
    result: fakeRun({
      code: 10,
      state: "handed-back",
      steps: [
        step("ci", { kind: "red", red: { tiers: ["fast"], criteria: ["AC1"] } }),
        step("ci", { kind: "red", red: { tiers: ["full"], criteria: ["AC1"] } }),
      ],
    }),
  }));
  const entry = issue(r.doc);
  assert(
    JSON.stringify(entry?.mostFrequentFailingCheck) === JSON.stringify({ name: "fast", count: 1 }),
    `criterion ids do not outrank the failed gates (got ${JSON.stringify(entry?.mostFrequentFailingCheck)})`,
  );
}

// Names supplied by another caller are still judged: prose and malformed lists
// cannot become host output or a set of one-character failures.
{
  const r = await verbRun(["7"], async () => ({
    summary: "work-lean #7: handed-back (exit 10)",
    result: fakeRun({
      code: 10,
      state: "handed-back",
      steps: [
        step("ci", {
          kind: "red",
          red: { tiers: ["full: 2 tests failed", "full"], criteria: [] },
        }),
        step("direct", {
          kind: "delivered",
          directVerify: {
            verdict: "red",
            verifiedHead: "feedbeef1234567890feedbeef1234567890abcd",
            reason: "private direct output",
            newlyFailing: "tests/not-a-list.test.ts" as never,
          },
        }),
      ],
    }),
  }));
  const entry = issue(r.doc);
  assert(
    JSON.stringify(entry?.mostFrequentFailingCheck) === JSON.stringify({ name: "full", count: 1 }),
    `log-shaped tier text is excluded (got ${JSON.stringify(entry?.mostFrequentFailingCheck)})`,
  );
  assert(
    !JSON.stringify(entry?.mostFrequentFailingCheck ?? null).includes("tests/not-a-list"),
    "a malformed name list is not spread into characters",
  );
}

// Proven review findings are checks too. Count their stable check names, not
// the commands, claims or check text that explain the finding.
{
  const proof = (check: string) => ({
    severity: "HIGH" as const,
    claim: "private claim",
    check,
    command: "private command",
    checkText: "private check text",
  });
  const r = await verbRun(["7"], async () => ({
    summary: "work-lean #7: handed-back (exit 10)",
    result: fakeRun({
      code: 10,
      state: "handed-back",
      steps: [
        step("review", {
          kind: "done",
          proofBlocking: [proof("tests/first.test.ts"), proof("tests/other.test.ts")],
        }),
        step("review", { kind: "done", proofBlocking: [proof("tests/first.test.ts")] }),
      ],
    }),
  }));
  const entry = issue(r.doc);
  assert(
    JSON.stringify(entry?.mostFrequentFailingCheck) ===
      JSON.stringify({ name: "tests/first.test.ts", count: 2 }),
    `proven review checks are counted by name (got ${JSON.stringify(entry?.mostFrequentFailingCheck)})`,
  );
  assert(
    JSON.stringify(entry?.roundsPerStep) === JSON.stringify({ review: 2 }),
    `review reruns are counted (got ${JSON.stringify(entry?.roundsPerStep)})`,
  );
  const published = JSON.stringify(entry?.mostFrequentFailingCheck ?? null);
  assert(
    !published.includes("private") && !published.includes("command") && !published.includes("text"),
    "review finding prose and commands stay out of the result field",
  );
}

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
