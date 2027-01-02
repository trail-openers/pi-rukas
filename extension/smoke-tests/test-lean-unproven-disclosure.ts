#!/usr/bin/env bun
/** Unproven proof-review findings must remain visible outside the state file's reason line. */
import { findingsComment } from "../src/lean-direct-proof-telemetry.ts";
import type { Judged } from "../src/lean-direct-proof-telemetry.ts";
import { unprovenDisclosure, unprovenRows } from "../src/lean-direct-unproven.ts";
import { unprovenDisclosureFromLog } from "../src/lean-direct-unproven-log.ts";
import { leanHandoff } from "../src/headless/work-lean-handoff.ts";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { engineFacts } from "../src/lean/engine-facts.ts";
import { runLean } from "../src/lean/engine.ts";
import { summarize } from "../src/lean/command.ts";
import { handbackBody } from "../src/lean/handback.ts";
import { buildOutcome } from "../src/lean/state-outcome.ts";
import { assertRunFile, createRun, loadRun } from "../src/lean/state.ts";
import type { LeanRun, Step } from "../src/lean/state.ts";
import { renderLeanStatus } from "../src/work-status.ts";
import { makeAssert, tempDir } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const claim = `The accepted connection is never served ${"x".repeat(220)}`;
const why = "run 1 of 3 failed without an assertion failure";
const judged: Judged = {
  finding: {
    severity: "MEDIUM",
    check: "proof-checks/serve.sh",
    command: "sh proof-checks/serve.sh",
    claim,
  },
  verdict: { proven: false, why },
};
const row = {
  severity: "MEDIUM",
  check: judged.finding.check,
  claim,
  why,
};
const reviewStep = {
  key: "7:review:0",
  state: "review",
  startedAt: 1,
  endedAt: 2,
  outcome: { kind: "done", reason: "review done", directUnproven: [row] },
} as unknown as Step;

// The PR comment says what is and is not established, without clipping the claim.
{
  const comment = findingsComment([judged]);
  assert(comment.includes(claim), "(AC1) the PR comment carries the complete finding text");
  assert(comment.includes(why), "(AC1) the PR comment carries why the check did not count");
  assert(comment.includes("MEDIUM unproven"), "(AC2) the PR comment labels the finding unproven");
  assert(
    comment.includes("not an established fault"),
    "(AC2) the PR comment does not present an unproven finding as a shown fault",
  );
}

// Every unproven row is listed, including one that never reached a verdict.
{
  const other = { ...row, severity: "LOW" as const, claim: "a second complete claim", why: "timed out" };
  const text = unprovenDisclosure([row, other]);
  assert(
    text.includes(claim) && text.includes(other.claim) && text.includes(other.why),
    "(AC1) every unproven finding keeps its own text and reason",
  );
  const unjudged = { ...judged.finding, claim: "not run claim", check: "proof-checks/other.sh" };
  const rows = unprovenRows([judged], [judged.finding, unjudged], { why: "review stopped" });
  assert(
    rows.length === 2 && rows[1]?.claim === "not run claim" && rows[1]?.why === "review stopped",
    "findings without a verdict are disclosed with the review's reason",
  );
}

// A later review with no rows must not erase an earlier review's unproven disclosure.
{
  const earlier = {
    ...reviewStep,
    key: "7:review:0",
    outcome: { kind: "done", reason: "first review", directUnproven: [row] },
  } as unknown as Step;
  const latest = {
    ...reviewStep,
    key: "7:review:1",
    outcome: { kind: "done", reason: "repair review" },
  } as unknown as Step;
  const steps = [earlier, latest];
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

// An older terminal stamp is replaced by the aggregate, not left beside a second disclosure.
{
  const latestRow = { ...row, claim: "latest round claim", why: "latest check passed" };
  const latest = {
    ...reviewStep,
    key: "7:review:1",
    outcome: { kind: "done", reason: "latest review", directUnproven: [latestRow] },
  } as unknown as Step;
  const steps = [reviewStep, latest];
  const run: LeanRun = {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: "a".repeat(40),
      branch: "lean/issue-7",
    }),
    state: "handed-back",
    result: { code: 10, reason: `handed back\n${unprovenDisclosure([latestRow])}` },
    steps,
  };
  const summary = summarize({ run, code: 10, state: "handed-back" }, 7);
  const printed = renderLeanStatus(run, "/repo");
  for (const text of [summary, printed]) {
    assert(
      text.includes(claim) &&
        text.includes(latestRow.claim) &&
        text.split("Unproven review findings").length - 1 === 1,
      "an older result stamp is replaced by one aggregate disclosure",
    );
  }
}

// The handback renderer reads the durable review rows, not the clipped reason prose.
{
  const body = handbackBody(7, {
    needed: "review done",
    branch: "lean/issue-7",
    pr: { kind: "none" },
    steps: [reviewStep],
  } as unknown as Parameters<typeof handbackBody>[1]);
  assert(body.includes(claim), "(AC1) the handoff comment lists the complete finding text");
  assert(body.includes(why), "(AC1) the handoff comment lists why it is unproven");
  assert(body.includes("not an established fault"), "(AC2) the handoff labels it not proven");
}

// The operator's printed status has the same disclosure, independently of its 300-character reason clip.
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
  assert(printed.includes(claim), "(AC1) the printed result lists the complete finding text");
  assert(printed.includes(why), "(AC1) the printed result lists why it is unproven");
  assert(printed.includes("not an established fault"), "(AC2) the printed result labels it not proven");
}

// The terminal result and the headless handoff retain the full disclosure, not a clipped reason.
{
  const body = handbackBody(7, {
    needed: "review done",
    branch: "lean/issue-7",
    pr: { kind: "none" },
    steps: [reviewStep],
  } as unknown as Parameters<typeof handbackBody>[1]);
  const handback = {
    key: "7:handback:0",
    state: "handback",
    startedAt: 3,
    endedAt: 4,
    outcome: { kind: "done", reason: "handback comment posted", posted: true, report: body },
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
  assert(reason.includes(claim) && reason.includes(why), "the terminal result carries the full disclosure");
  const handoff = leanHandoff(run, undefined);
  assert(
    handoff?.body?.includes(claim) === true && handoff.body.includes(why),
    "the headless handoff body carries the full disclosure beyond its reason clip",
  );
}

// A report withheld by the public-text check stays withheld; its disclosure is not a second channel.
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
  const handoff = leanHandoff(run, undefined);
  assert(
    handoff?.body?.includes(claim) !== true,
    "a withheld handback does not republish the unproven finding in its projection",
  );
  const summary = summarize({ run, code: 10, state: "handed-back" }, 7);
  assert(
    !summary.includes(claim) && summary.includes("public-text check"),
    "a withheld handback also stays withheld in the printed summary",
  );
  const printed = renderLeanStatus(run, "/repo");
  assert(
    !printed.includes(claim) && printed.includes("public-text check"),
    "a withheld handback stays withheld in the operator status too",
  );
}

// Public-path normalisation happens before the handoff projection. It must not make the
// projection append a second, differently-rendered disclosure to the report that already has one.
{
  const claim = `complete /repo/x ${"q".repeat(600)}`;
  const row = { severity: "MEDIUM" as const, claim, check: "proof-checks/g.sh", why };
  const review = {
    key: "7:review:2",
    state: "review",
    startedAt: 1,
    endedAt: 2,
    outcome: { kind: "done", reason: "review done", directUnproven: [row] },
  } as unknown as Step;
  const report = handbackBody(7, {
    needed: "review done",
    branch: "lean/issue-7",
    pr: { kind: "none" },
    steps: [review],
  });
  const handback = {
    key: "7:handback:2",
    state: "handback",
    startedAt: 3,
    endedAt: 4,
    outcome: {
      kind: "done",
      reason: "handback comment posted",
      posted: false,
      channel: "host",
      report,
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
    steps: [review, handback],
  };
  const result = leanIssueResult(run, 10, "/repo");
  const body = result.handoff?.body ?? "";
  assert(
    body.includes(`complete <repo>/x ${"q".repeat(600)}`),
    "(AC1) path normalisation keeps the complete finding text beyond the reason clip",
  );
  assert(
    body.split("Unproven review findings").length - 1 === 1,
    "the projected host report does not duplicate its disclosure",
  );
}

// An incomplete review takes the engine's error stamp, not the normal transition stamp. The
// terminal result must carry the same disclosure on that path too.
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
    result.run.steps.find((step) => step.state === "review")?.outcome?.directUnproven?.[0]?.claim ===
      claim,
    "a thrown review carries its saved rows on the error outcome",
  );
  assert(
    loadRun(dir.dir, 7)?.steps.find((step) => step.state === "review")?.outcome?.directUnproven?.[0]
      ?.claim === claim,
    "the thrown review's rows survive a reload",
  );
  dir.cleanup();
}

// The normal transition stamps through reasonFor and endRun both; the disclosure must appear once.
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
    "the normal terminal stamp does not duplicate the disclosure",
  );
  dir.cleanup();
}

// A resumed run returns its stored result verbatim; the printed summary still has to disclose
// rows that predate the durable field or a result stamped by an older runner.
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
  const summary = summarize({ run, code: 10, state: "handed-back" }, 7);
  assert(summary.includes(claim) && summary.includes("not an established fault"), "the printed summary carries the disclosure");
}

// The structured rows survive the same outcome rebuild used when a state file is loaded.
{
  const built = buildOutcome(
    { kind: "done", reason: "review done", directUnproven: [row] },
    "review",
  ) as unknown as Record<string, unknown>;
  const builtRows = built.directUnproven as Array<typeof row> | undefined;
  assert(
    builtRows?.length === 1 &&
      builtRows[0]?.severity === row.severity &&
      builtRows[0]?.check === row.check &&
      builtRows[0]?.claim === row.claim &&
      builtRows[0]?.why === row.why,
    "the review's unproven rows survive the durable-record round trip",
  );
}

// Progress written before a thrown review must survive the state loader, not just the in-memory
// engine merge: the rows are the evidence the error outcome and every later projection need.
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

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-unproven-disclosure");
