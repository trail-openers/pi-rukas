#!/usr/bin/env bun
/** The direct step checks the base fast tier before buying a developer. */
import nodeAssert from "node:assert/strict";
import { directBaseVerifyProblem } from "../src/lean-direct-base-verify-record.ts";
import { withEnv } from "./lib/env-scope.ts";
import { type Row, gate } from "./lib/lean-direct-gate-harness.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const red = [
  { code: 1, out: "typecheck: base failure" },
  { code: 1, out: "typecheck: base failure again" },
];

/** The red row's dispatch assertion, shared with the fixture-mutant observation. */
function assertZeroDispatch(r: Row): void {
  nodeAssert.equal(
    r.prompts.length,
    0,
    `(red base) no developer or finisher was dispatched (${r.prompts.length})`,
  );
}

// Two red observations in fresh base checkouts park before the first developer.
{
  const r = await gate({}, { verify: { fast: "typecheck" }, baseVerify: red });
  assertZeroDispatch(r);
  assert(
    r.outcome.kind === "fell-through",
    `(red base) the direct step fell through (${String(r.outcome.kind)})`,
  );
  assert(
    String(r.outcome.reason).includes("[baseline-red]") &&
      String(r.outcome.reason).includes("typecheck: base failure again"),
    `(red base) the hand-off names the baseline cause and failing output (${String(r.outcome.reason)})`,
  );
  assert(
    String(r.handback.report).includes("typecheck: base failure again"),
    "(red base) the posted hand-back carries the failing output tail",
  );
  assert(
    r.runs === "fast@base fast@base",
    `(red base) exactly two base probes ran (${r.runs})`,
  );
  const record = r.outcome.directBaseVerify as
    | { status?: string; runs?: number; parked?: boolean; seconds?: number }
    | undefined;
  assert(
    record?.status === "red" &&
      record.runs === 2 &&
      record.parked === true &&
      (record.seconds ?? -1) >= 0,
    `(red base) the record carries the confirmed red and its wall time (${JSON.stringify(record)})`,
  );
}

// A green base pays for one fast-tier probe and reaches the developer exactly as before.
{
  const r = await gate({}, { verify: { fast: "typecheck" }, baseVerify: [{}] });
  assert(
    r.outcome.kind === "delivered",
    `(green base) the direct step delivered (${String(r.outcome.kind)})`,
  );
  assert(
    r.prompts.length === 2,
    `(green base) the first child and finisher ran (${r.prompts.length})`,
  );
  assert(
    r.runs === "fast@base roster@head fast@head",
    `(green base) one added fast@base leg and no suite run (${r.runs})`,
  );
  const record = r.outcome.directBaseVerify as
    | { status?: string; runs?: number; seconds?: number }
    | undefined;
  assert(
    record?.status === "green" && record.runs === 1 && (record.seconds ?? -1) >= 0,
    `(green base) the record distinguishes green and quotes its wall time (${JSON.stringify(record)})`,
  );
  const persisted = r.reloadedOutcome.directBaseVerify as
    | { status?: string; seconds?: number }
    | undefined;
  assert(
    persisted?.status === "green" && persisted.seconds === record?.seconds,
    `(green base) the measured record survives the durable run record (${JSON.stringify(persisted)})`,
  );
}

// A red that the second probe does not confirm is a note, not a baseline-red park.
{
  const r = await gate(
    {},
    { verify: { fast: "typecheck" }, baseVerify: [red[0] ?? {}, {}] },
  );
  assert(r.prompts.length > 0, "(unconfirmed red) the developer still ran");
  const record = r.outcome.directBaseVerify as
    | { status?: string; runs?: number; parked?: boolean }
    | undefined;
  assert(
    record?.status === "unknown" && record.runs === 2 && record.parked === undefined,
    `(unconfirmed red) the record does not claim a confirmed red (${JSON.stringify(record)})`,
  );
}

// An unreadable probe is reported and never silently read as green.
{
  const r = await gate(
    {},
    { verify: { fast: "typecheck" }, baseVerify: [{ killed: true }] },
  );
  assert(r.prompts.length > 0, "(unreadable base) the developer still ran");
  const record = r.outcome.directBaseVerify as
    | { status?: string; reason?: string }
    | undefined;
  assert(
    record?.status === "unknown" && String(record.reason).includes("unreadable"),
    `(unreadable base) the record says unreadable, not green (${JSON.stringify(record)})`,
  );
}

// An executor rejection without an exit status is unreadable, never a green base.
{
  const r = await gate(
    {},
    { verify: { fast: "typecheck" }, baseVerify: [{ noExitStatus: true, out: "no exit status" }] },
  );
  assert(r.prompts.length > 0, "(no exit status) the developer still ran");
  const record = r.outcome.directBaseVerify as { status?: string; reason?: string } | undefined;
  assert(
    record?.status === "unknown" && String(record.reason).includes("unreadable"),
    `(no exit status) the record says unreadable, not green (${JSON.stringify(record)})`,
  );
}

// No fast tier is a named skip, not a fallback to the offline suite.
{
  const r = await gate({}, { verify: { fast: "" }, baseVerify: red });
  assert(r.prompts.length > 0, "(no fast tier) the developer still ran");
  const record = r.outcome.directBaseVerify as
    | { status?: string; runs?: number; reason?: string }
    | undefined;
  assert(
    record?.status === "skipped" &&
      record.runs === 0 &&
      String(record.reason).includes("no verify.fast"),
    `(no fast tier) the skip is named and no probe ran (${JSON.stringify(record)})`,
  );
}

// The verify-gate switch is a named skip, not an implicit green.
{
  const r = await withEnv({ PI_ENSEMBLE_VERIFY: "0" }, () =>
    gate({}, { verify: { fast: "typecheck" }, baseVerify: red }),
  );
  assert(r.prompts.length > 0, "(verify gate off) the developer still ran");
  const record = r.outcome.directBaseVerify as { status?: string; reason?: string } | undefined;
  assert(
    record?.status === "skipped" && String(record.reason).includes("PI_ENSEMBLE_VERIFY=0"),
    `(verify gate off) the skip names the switch (${JSON.stringify(record)})`,
  );
}

// The baseline-probe switch also recognises the documented false spelling.
{
  const r = await withEnv({ PI_ENSEMBLE_DEVELOP_BASELINE_PROBE: "false" }, () =>
    gate({}, { verify: { fast: "typecheck" }, baseVerify: red }),
  );
  assert(r.prompts.length > 0, "(probe switch false) the developer still ran");
  const record = r.outcome.directBaseVerify as { status?: string; reason?: string } | undefined;
  assert(
    record?.status === "skipped" &&
      String(record.reason).includes("PI_ENSEMBLE_DEVELOP_BASELINE_PROBE=false"),
    `(probe switch false) the skip names the switch (${JSON.stringify(record)})`,
  );
}

// The fixture mutant skips the pre-check; the original red-row assertion must fail under it.
{
  const r = await gate(
    {},
    { verify: { fast: "typecheck" }, baseVerify: red, skipBaseVerify: true },
  );
  nodeAssert.throws(
    () => assertZeroDispatch(r),
    /no developer or finisher was dispatched/,
    "(mutant) the original zero-dispatch assertion observed its failure",
  );
}

// The durable field refuses a red that does not have two confirming runs.
assert(
  directBaseVerifyProblem({
    status: "green",
    runs: 1,
    seconds: 0,
    reason: "ok",
  }) === undefined &&
    directBaseVerifyProblem({
      status: "red",
      runs: 1,
      seconds: 0,
      reason: "bad",
    }) !== undefined,
  "(record) a one-run red is not a valid baseline park",
);

cleanupRoots();
process.exit(failures());
