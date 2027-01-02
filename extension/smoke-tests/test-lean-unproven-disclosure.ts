#!/usr/bin/env bun
/** Unproven proof findings must survive outside the review reason's clipped display line. */
import { leanHandoff } from "../src/headless/work-lean-handoff.ts";
import { findingsComment } from "../src/lean-direct-proof-telemetry.ts";
import type { Judged } from "../src/lean-direct-proof-telemetry.ts";
import {
  unprovenDisclosureFromLog,
  withUnprovenDisclosure,
} from "../src/lean-direct-unproven-log.ts";
import { unprovenDisclosure, unprovenRows } from "../src/lean-direct-unproven.ts";
import { summarize } from "../src/lean/command.ts";
import { engineFacts } from "../src/lean/engine-facts.ts";
import { runLean } from "../src/lean/engine.ts";
import { handbackBody, handbackOutcome } from "../src/lean/handback.ts";
import { buildOutcome } from "../src/lean/state-outcome.ts";
import { assertRunFile, createRun, loadRun } from "../src/lean/state.ts";
import type { LeanRun, Step } from "../src/lean/state.ts";
import { renderLeanStatus } from "../src/work-status.ts";
import { makeAssert, tempDir } from "./lib/lean-engine-fixtures.ts";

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
  finding: {
    severity: row.severity,
    check: row.check,
    command: `sh ${row.check}`,
    claim: row.claim,
  },
  verdict: { proven: false, why: row.why },
};
const reviewStep = {
  key: "7:review:0",
  state: "review",
  startedAt: 1,
  endedAt: 2,
  outcome: { kind: "done", reason: "review done", directUnproven: [row] },
} as unknown as Step;

{
  const comment = findingsComment([judged]);
  assert(comment.includes(claim), "(AC1) the PR comment carries the complete finding text");
  assert(comment.includes(why), "(AC1) the PR comment carries why the check did not count");
  assert(comment.includes("MEDIUM unproven"), "(AC2) the finding is labelled unproven");
  assert(
    comment.includes("not an established fault"),
    "(AC3) the PR comment does not present it as an established fault",
  );
}

{
  const body = handbackBody(7, {
    needed: "review done",
    branch: "lean/issue-7",
    pr: { kind: "none" },
    steps: [reviewStep],
  } as never);
  assert(body.includes(claim) && body.includes(why), "(AC1) the handback carries the full row");
  assert(body.includes("not an established fault"), "(AC3) the handback labels it unproven");
}

{
  let posted = "";
  await handbackOutcome(
    { repoRoot: "/tmp", issue: 7, run: { branch: "lean/issue-7" }, steps: [reviewStep] } as never,
    async (_root, _issue, body) => {
      posted = body;
    },
    async () => undefined,
    Promise.resolve({ kind: "none" as const }),
  );
  assert(
    posted.includes(claim) && posted.includes(why) && posted.includes("not an established fault"),
    "(AC1/AC3) the actual handback poster includes the complete unproven row",
  );
}

{
  const built = buildOutcome({ kind: "done", directUnproven: [row] }, "review") as unknown as {
    directUnproven?: (typeof row)[];
  };
  assert(
    built.directUnproven?.[0]?.claim === claim && built.directUnproven[0].why === why,
    "the durable outcome keeps the complete finding and verdict reason",
  );
}

{
  const run: LeanRun = {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: "a".repeat(40),
      branch: "lean/issue-7",
    }),
    state: "handed-back",
    result: { code: 10, reason: "handed back" },
    steps: [reviewStep],
  };
  const printed = renderLeanStatus(run, "/repo");
  assert(
    printed.includes(claim) && printed.includes(why),
    "(AC1) the printed result carries the row",
  );
  assert(
    printed.includes("not an established fault"),
    "(AC3) the printed result labels it unproven",
  );
}

{
  const other = {
    ...row,
    severity: "LOW" as const,
    claim: "a second complete claim",
    why: "timed out",
  };
  const text = unprovenDisclosure([row, other]);
  assert(
    text.includes(claim) && text.includes(other.claim) && text.includes(other.why),
    "(AC1) every unproven finding keeps its own complete text and reason",
  );
  const unjudged = { ...judged.finding, claim: "not run claim", check: "proof-checks/other.sh" };
  const rows = unprovenRows([judged], [judged.finding, unjudged], { why: "review stopped" });
  assert(
    rows.length === 2 && rows[1]?.claim === "not run claim" && rows[1]?.why === "review stopped",
    "findings without a verdict are disclosed with the review's reason",
  );
}

{
  // Weighing and budget salvage clone judged rows; a proven finding must not reappear as unproven
  // merely because its finding object is no longer the same reference.
  const statedFinding = { ...judged.finding, claim: "proven after a cloned verdict" };
  const cloned = {
    finding: { ...statedFinding },
    verdict: { proven: true, why: "assertion failure in all three runs" },
  };
  const rows = unprovenRows([cloned], [statedFinding]);
  assert(rows.length === 0, "a cloned proven verdict does not create a false unproven row");
}

{
  const latest = {
    ...reviewStep,
    key: "7:review:1",
    outcome: { kind: "done", reason: "repair review" },
  } as unknown as Step;
  const steps = [reviewStep, latest];
  assert(
    unprovenDisclosureFromLog(steps).includes(claim),
    "(AC1) an earlier unproven row survives a later clean review",
  );
  const body = handbackBody(7, {
    needed: "repair review",
    branch: "lean/issue-7",
    pr: { kind: "none" },
    steps,
  });
  assert(body.includes(claim) && body.includes(why), "(AC1) the handoff includes earlier rows");
}

{
  const laterProven = {
    ...reviewStep,
    key: "7:review:1",
    outcome: {
      kind: "done",
      reason: "repair review",
      directProven: [
        {
          severity: row.severity,
          claim: row.claim,
          check: row.check,
          why: "assertion failure in all three runs",
        },
      ],
    },
  } as unknown as Step;
  const steps = [reviewStep, laterProven];
  assert(
    unprovenDisclosureFromLog(steps) === "",
    "a later proven verdict retires the earlier unproven row",
  );
  const stamped = withUnprovenDisclosure("handed back", [reviewStep]);
  assert(
    withUnprovenDisclosure(stamped, steps) === "handed back",
    "a later proven verdict removes an older terminal disclosure",
  );
}

{
  const reason = withUnprovenDisclosure("handed back", [reviewStep]);
  assert(
    reason.includes(claim) && reason.split("Unproven review findings").length - 1 === 1,
    "the terminal reason carries one complete disclosure",
  );
  assert(
    withUnprovenDisclosure(reason, [reviewStep]) === reason,
    "adding the disclosure again does not duplicate it",
  );
}

{
  const report = handbackBody(7, {
    needed: "review done",
    branch: "lean/issue-7",
    pr: { kind: "none" },
    steps: [reviewStep],
  });
  const handback = {
    key: "7:handback:0",
    state: "handback",
    startedAt: 3,
    endedAt: 4,
    outcome: { kind: "done", reason: "handback comment posted", posted: true, report },
  } as unknown as Step;
  const run: LeanRun = {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: "a".repeat(40),
      branch: "lean/issue-7",
    }),
    state: "handed-back",
    steps: [reviewStep, handback],
  };
  const reason = engineFacts.reasonFor("handed-back", handback.outcome, run.steps);
  assert(
    reason.includes(claim) && reason.includes(why),
    "the terminal result carries the full disclosure",
  );
  const handoff = leanHandoff(run, undefined);
  assert(
    handoff?.body?.includes(claim) === true && handoff.body.includes(why),
    "the headless handoff body carries the full disclosure beyond its reason clip",
  );
  assert(
    summarize({ run, code: 10, state: "handed-back" }, 7).includes(claim),
    "the printed summary carries the disclosure",
  );
}

{
  const loaded = assertRunFile(
    {
      ...createRun({
        issue: 7,
        version: "test",
        models: {},
        baseSha: "a".repeat(40),
        branch: "lean/issue-7",
      }),
      state: "review",
      steps: [
        {
          key: "7:review:0",
          state: "review",
          startedAt: 1,
          progress: { directUnproven: [row] },
        },
      ],
    },
    "test",
  );
  assert(
    loaded.steps[0]?.progress?.directUnproven?.[0]?.claim === claim,
    "the durable progress row survives the state-file round trip",
  );
}

{
  const dir = tempDir();
  const result = await runLean({
    repoRoot: dir.dir,
    issue: 7,
    seed: { version: "test", baseSha: "a".repeat(40), branch: "lean/issue-7" },
    handlers: {
      ready: async () => ({ kind: "ok" }),
      direct: async () => ({ kind: "delivered", directHead: "b".repeat(40) }),
      publish: async () => ({ kind: "ok" }),
      review: async (ctx) => {
        ctx.noteProgress?.({ directUnproven: [row] });
        throw new Error("review stopped");
      },
    },
  });
  assert(
    result.run.result?.reason.includes(claim) === true &&
      result.run.result.reason.includes("not an established fault"),
    "the engine's error terminal result carries the complete unproven disclosure",
  );
  assert(
    loadRun(dir.dir, 7)?.steps.find((step) => step.state === "review")?.outcome?.directUnproven?.[0]
      ?.claim === claim,
    "the thrown review's rows survive a reload",
  );
  dir.cleanup();
}

{
  const latestRow = { ...row, claim: "latest round claim", why: "latest check passed" };
  const latest = {
    ...reviewStep,
    key: "7:review:1",
    outcome: { kind: "done", reason: "latest review", directUnproven: [latestRow] },
  } as unknown as Step;
  const run: LeanRun = {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: "a".repeat(40),
      branch: "lean/issue-7",
    }),
    state: "handed-back",
    result: { code: 10, reason: `handed back\n${unprovenDisclosure([row])}` },
    steps: [reviewStep, latest],
  };
  for (const text of [
    summarize({ run, code: 10, state: "handed-back" }, 7),
    renderLeanStatus(run, "/repo"),
  ]) {
    assert(
      text.includes(claim) &&
        text.includes(latestRow.claim) &&
        text.split("Unproven review findings").length - 1 === 1,
      "an older result stamp is replaced by one aggregate disclosure",
    );
  }
}

{
  const handback = {
    key: "7:handback:1",
    state: "handback",
    startedAt: 3,
    endedAt: 4,
    outcome: {
      kind: "done",
      reason: "handback comment posted",
      posted: true,
      report: "withheld report",
      withheld: "public-text check",
    },
  } as unknown as Step;
  const run: LeanRun = {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: "a".repeat(40),
      branch: "lean/issue-7",
    }),
    state: "handed-back",
    result: { code: 10, reason: "handback comment posted" },
    steps: [reviewStep, handback],
  };
  assert(!leanHandoff(run, undefined)?.body?.includes(claim), "a withheld handback stays withheld");
  for (const text of [
    summarize({ run, code: 10, state: "handed-back" }, 7),
    renderLeanStatus(run, "/repo"),
  ]) {
    assert(
      !text.includes(claim) && text.includes("public-text check"),
      "a withheld report does not republish the finding",
    );
  }
}

{
  const dir = tempDir();
  const result = await runLean({
    repoRoot: dir.dir,
    issue: 7,
    seed: { version: "test", baseSha: "a".repeat(40), branch: "lean/issue-7" },
    handlers: {
      ready: async () => ({ kind: "ok" }),
      direct: async () => ({ kind: "delivered", directHead: "b".repeat(40) }),
      publish: async () => ({ kind: "ok" }),
      review: async () => ({ kind: "done", directUnproven: [row] }),
      handback: async () => ({ kind: "done", reason: "handback comment posted", posted: true }),
    },
  });
  assert(
    result.run.result?.reason.includes(claim) === true &&
      result.run.result.reason.split("Unproven review findings").length - 1 === 1,
    "the normal terminal stamp carries one disclosure",
  );
  dir.cleanup();
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-unproven-disclosure");
