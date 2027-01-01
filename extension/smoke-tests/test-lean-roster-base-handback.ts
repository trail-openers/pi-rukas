#!/usr/bin/env bun
/**
 * A narrowed roster base leg that cannot produce an answer hands back at the base commit.
 *
 * The real direct gate and run-counting stub are used here. A base hand-back is a refusal, not a
 * roster: it must not excuse the head's failure, invent an empty base, or ask for the whole suite
 * again. The no-exit-status rows also pin the shared head/base reading of a report written beside
 * a rejection that carries no numeric exit.
 */
import { FAILING_ID, type Row, gate } from "./lib/lean-direct-gate-harness.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const red = {
  code: 1,
  out: "FAILED tests/x.py::a",
  failing: [FAILING_ID],
  passing: ["t::green"],
};

const baseEntries = (r: Row): number =>
  r.runs.split(" ").filter((leg) => leg === "roster@base").length;

function assertBaseHandback(r: Row, label: string, needle: string, ran: boolean): void {
  const reason = String(r.verify.reason);
  assert(
    r.verify.verdict === "unknown",
    `(${label}) the gate answers unknown (${String(r.verify.verdict)}: ${reason.slice(0, 220)})`,
  );
  assert(
    reason.includes("project roster: at the base commit") && reason.includes(needle),
    `(${label}) the refusal names the roster base leg and its reason (${reason.slice(0, 260)})`,
  );
  assert(
    r.verify.baseSkipped === undefined && r.reloaded.baseSkipped === undefined,
    `(${label}) no base skip is claimed without a roster`,
  );
  assert(
    r.verify.projectRoster === undefined &&
      r.reloaded.projectRoster === undefined &&
      r.verify.newlyFailing === undefined,
    `(${label}) no roster or head-failure excuse is recorded`,
  );
  assert(
    r.baseAsk.checkouts === 1,
    `(${label}) one base checkout (${String(r.baseAsk.checkouts)})`,
  );
  if (ran) {
    assert(
      r.baseAsk.asks === 1 && baseEntries(r) === 1,
      `(${label}) one narrowed base ask and one roster@base run (${String(r.baseAsk.asks)}/${baseEntries(r)}: ${r.runs})`,
    );
  } else {
    assert(
      r.baseAsk.asks === 0 && baseEntries(r) === 0,
      `(${label}) no runner is asked when the base command cannot name a report (${String(r.baseAsk.asks)}/${baseEntries(r)}: ${r.runs})`,
    );
  }
}

// Arm A: the command cannot name a report for the base tree, so the base is refused before its
// runner is asked. The stub writes the head's default report to let the head arm reach this row.
{
  const r = await gate(
    {
      "roster@head": { ...red, writeReport: true },
      "roster@base": { writeReport: true, failing: [FAILING_ID] },
    },
    { verify: { roster: "bash ./run-all.sh {dir}" } },
  );
  assertBaseHandback(
    r,
    "no report before the base run",
    "writes no report the base run can be asked for",
    false,
  );
}

// Arm B: the base runner exits numerically but leaves no readable report.
{
  const r = await gate({
    "roster@head": red,
    "roster@base": { code: 3, failing: null },
  });
  assertBaseHandback(r, "no report after the base run", "was not readable after the run", true);
  assert(
    String(r.verify.reason).includes("exit 3"),
    `(no report after the base run) the refusal keeps the observed exit (${String(r.verify.reason).slice(0, 260)})`,
  );
}

// A killed narrowed base run is one ask, not a whole-suite retry and not an empty base.
{
  const r = await gate({
    "roster@head": red,
    "roster@base": { killed: true },
  });
  assertBaseHandback(r, "killed base", "killed or timed out", true);
}

// A readable but empty report observed no tests and is likewise a hand-back.
{
  const r = await gate({
    "roster@head": red,
    "roster@base": { emptyReport: true },
  });
  assertBaseHandback(r, "empty base report", "named no test", true);
  assert(r.baseAsk.baseNamed.length === 0, "(empty base report) the stub wrote no test names");
}

// AC2: a report written beside a rejection with no numeric exit is a hand-back at HEAD too.
{
  const r = await gate({ "roster@head": { ...red, noExitStatus: true } });
  const reason = String(r.verify.reason);
  assert(
    r.verify.verdict === "unknown" &&
      reason.includes("at head: the roster run produced no exit status (none)") &&
      r.baseAsk.asks === 0 &&
      baseEntries(r) === 0 &&
      r.verify.baseSkipped === undefined &&
      r.verify.projectRoster === undefined,
    `(no exit status at head) the readable report does not make the run observed (${reason.slice(0, 240)})`,
  );
}

// The same reading at BASE: the stub wrote and named the failing id, but no exit status arrived.
{
  const r = await gate({
    "roster@head": red,
    "roster@base": { noExitStatus: true, failing: [FAILING_ID] },
  });
  assertBaseHandback(r, "no exit status at base", "produced no exit status", true);
  assert(
    r.baseAsk.baseNamed.includes(FAILING_ID),
    `(no exit status at base) the written report named the test (${JSON.stringify(r.baseAsk.baseNamed)})`,
  );
}

cleanupRoots();
process.exit(failures());
