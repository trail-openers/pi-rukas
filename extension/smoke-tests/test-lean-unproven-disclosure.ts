#!/usr/bin/env bun
/** Unproven proof findings remain visible, complete, and explicitly unproven outside the state file. */
import { leanHandoff } from "../src/headless/work-lean-handoff.ts";
import { summarize } from "../src/lean/command.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { ProofEvidence } from "../src/lean-direct-proof-record.ts";
import {
  newProofReviewState,
  noteUnprovenProgress,
} from "../src/lean-direct-proof-review-arms.ts";
import { findingsComment } from "../src/lean-direct-proof-telemetry.ts";
import type { Judged } from "../src/lean-direct-proof-telemetry.ts";
import {
  unprovenDisclosureFromLog,
  withUnprovenDisclosure,
} from "../src/lean-direct-unproven-log.ts";
import { unprovenDisclosure, unprovenRows } from "../src/lean-direct-unproven.ts";
import { handbackBody, handbackOutcome } from "../src/lean/handback.ts";
import { buildOutcome } from "../src/lean/state-outcome.ts";
import { assertRunFile, createRun } from "../src/lean/state.ts";
import type { LeanRun, Outcome, Step } from "../src/lean/state.ts";
import { renderLeanStatus } from "../src/work-status.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const claim = `The accepted connection is never served ${"x".repeat(220)}`;
const why = "run 1 of 3 failed without an assertion failure";
const row = {
  severity: "MEDIUM" as const,
  check: "proof-checks/serve.sh",
  claim,
  why,
};
const judged: Judged = {
  finding: { ...row, command: `sh ${row.check}` },
  verdict: { proven: false, why },
};
const reviewStep = {
  key: "7:review:0",
  state: "review",
  startedAt: 1,
  endedAt: 2,
  outcome: { kind: "done", reason: "review done", directUnproven: [row] },
} as unknown as Step;

// The PR comment carries the weight, the whole text, the reason, and the unproven caveat.
{
  const comment = findingsComment([judged]);
  assert(comment.includes(claim) && comment.includes(why), "(AC1) the PR comment carries the complete row");
  assert(comment.includes("MEDIUM unproven"), "(AC1) the weight is present");
  assert(
    comment.includes("NOT PROVEN") && comment.includes("not an established fault"),
    "(AC2) the comment says the finding is not an established fault",
  );
}

// Every stated finding is disclosed, including one whose check never reached a verdict.
{
  const other = { ...judged.finding, claim: "not run claim", check: "proof-checks/other.sh" };
  const rows = unprovenRows([judged], [judged.finding, other], { why: "review stopped" });
  assert(rows.length === 2 && rows[1]?.claim === other.claim && rows[1]?.why === "review stopped", "unjudged findings keep their own reason");
  const text = unprovenDisclosure(rows);
  assert(text.includes(claim) && text.includes(other.claim) && text.includes("review stopped"), "the disclosure lists every row in full");
  const rebuilt = { ...judged.finding, checkText: "different bytes" };
  const one = unprovenRows([judged], [rebuilt], { why: "review stopped" });
  assert(one.length === 1 && one[0]?.why === why, "a rebuilt finding keeps its verdict reason, not a generic unjudged reason");
  const blank = unprovenRows([{ ...judged, verdict: { proven: false, why: "  " } }]);
  assert(blank[0]?.why.includes("did not record"), "a blank verdict reason still produces a disclosable reason");
  const both = findingsComment([judged, { finding: other, verdict: { proven: false, why: "review stopped" } }]);
  assert(both.includes(claim) && both.includes(other.claim), "the PR comment lists every unproven finding");
  const multi = { ...reviewStep, outcome: { kind: "done", directUnproven: rows } } as unknown as Step;
  const handback = handbackBody(7, { needed: "review done", branch: "lean/issue-7", pr: { kind: "none" }, steps: [multi] });
  assert(handback.includes(claim) && handback.includes(other.claim), "the handoff comment lists every unproven finding");
}

// The actual handback renderer and poster include the row, not just the bounded reason.
{
  const body = handbackBody(7, {
    needed: "review done",
    branch: "lean/issue-7",
    pr: { kind: "none" },
    steps: [reviewStep],
  });
  assert(body.includes(claim) && body.includes(why) && body.includes("not an established fault"), "the handback body carries the complete disclosure");
  let posted = "";
  await handbackOutcome(
    { repoRoot: "/tmp", issue: 7, run: { branch: "lean/issue-7" }, steps: [reviewStep] } as never,
    async (_root, _issue, text) => {
      posted = text;
    },
    async () => undefined,
    Promise.resolve({ kind: "none" as const }),
  );
  assert(posted.includes(claim) && posted.includes(why), "the handback poster carries the complete disclosure");
}

// The durable outcome and the log-based result keep the same complete row.
{
  const built = buildOutcome({ kind: "done", directUnproven: [row] }, "review") as unknown as {
    directUnproven?: typeof row[];
  };
  assert(built.directUnproven?.[0]?.claim === claim && built.directUnproven[0].why === why, "the durable outcome keeps the complete row");
  const run: LeanRun = {
    ...createRun({ issue: 7, version: "test", models: {}, baseSha: "a".repeat(40), branch: "lean/issue-7" }),
    state: "handed-back",
    result: { code: 10, reason: "handed back" },
    steps: [reviewStep],
  };
  const loaded = assertRunFile(JSON.parse(JSON.stringify(run)), "test-state.json");
  assert(loaded.steps[0]?.outcome?.directUnproven?.[0]?.claim === claim, "the state-file round trip keeps the complete row");
  const cleared = assertRunFile(JSON.parse(JSON.stringify({
    ...run,
    steps: [{
      ...reviewStep,
      outcome: { kind: "done", directUnproven: [], directProven: [] },
      progress: { directUnproven: [row] },
    }],
  })), "cleared-state.json");
  assert(cleared.steps[0]?.outcome?.directUnproven?.length === 0, "an empty outcome is a durable clearing tombstone");
  assert(unprovenDisclosureFromLog(cleared.steps) === "", "a cleared outcome cannot resurrect progress rows");
  const printed = renderLeanStatus(run, "/repo");
  assert(printed.includes(claim) && printed.includes(why) && printed.includes("not an established fault"), "the printed result carries the disclosure");
  assert(summarize({ run, code: 10, state: "handed-back" }, 7).includes(claim), "the printed summary carries the disclosure");
  const handback = {
    key: "7:handback:0",
    state: "handback",
    startedAt: 3,
    endedAt: 4,
    outcome: { kind: "done", reason: "handback comment posted", posted: true, report: handbackBody(7, { needed: "review done", branch: "lean/issue-7", pr: { kind: "none" }, steps: [reviewStep] }) },
  } as unknown as Step;
  const withReport = { ...run, steps: [reviewStep, handback] };
  assert(leanHandoff(withReport, undefined)?.body?.includes(claim) === true, "the host handoff carries the disclosure beyond its reason clip");
}

// A later clean review does not erase an earlier row; a later proven verdict retires it.
{
  const latest = { ...reviewStep, key: "7:review:1", outcome: { kind: "done", reason: "repair review" } } as unknown as Step;
  assert(unprovenDisclosureFromLog([reviewStep, latest]).includes(claim), "an earlier unproven row survives a later clean review");
  const proven = {
    ...reviewStep,
    key: "7:review:1",
    outcome: { kind: "done", reason: "repair review", directProven: [{ ...row, why: "proven" }] },
  } as unknown as Step;
  assert(unprovenDisclosureFromLog([reviewStep, proven]) === "", "a later proven verdict retires the earlier row");
  const changed = {
    ...reviewStep,
    key: "7:review:1",
    outcome: { kind: "done", directUnproven: [{ ...row, why: "new reason" }] },
  } as unknown as Step;
  const latestText = unprovenDisclosureFromLog([reviewStep, changed]);
  assert(latestText.includes("new reason") && !latestText.includes(why), "the latest verdict replaces the same finding's earlier row");
  assert(unprovenDisclosureFromLog([reviewStep], [judged]) === "", "the current PR rows are not repeated from the earlier log");
  const stamped = withUnprovenDisclosure("handed back", [reviewStep]);
  assert(withUnprovenDisclosure(stamped, [reviewStep]) === stamped, "the disclosure is stamped once");
}

// An incomplete retry preserves the write-ahead disclosure; a readable done retry clears it.
{
  const previous = {
    key: "7:review:0",
    state: "review",
    startedAt: 1,
    progress: { directUnproven: [row] },
  } as unknown as Step;
  let saved: Partial<Outcome> | undefined;
  const ctx = {
    steps: [previous],
    stepKey: "7:review:0",
    noteProgress: (fields: Partial<Outcome>) => {
      saved = fields;
    },
  } as unknown as HandlerCtx;
  noteUnprovenProgress(ctx, newProofReviewState(new ProofEvidence()));
  assert(saved === undefined, "an incomplete retry does not erase the earlier row");
  const complete = newProofReviewState(new ProofEvidence());
  complete.complete = true;
  noteUnprovenProgress(ctx, complete);
  assert(saved?.directUnproven?.length === 0 && saved?.directProven?.length === 0, "a clean done retry clears stale rows");
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-unproven-disclosure");
