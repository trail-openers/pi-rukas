#!/usr/bin/env bun
/** The direct gate compares failures with the base and discloses every excused one. */
import { rmSync } from "node:fs";
import { directVerifyProblem } from "../src/lean-direct-fields.ts";
import { RECORD_MAX_ENTRIES } from "../src/lean/state-outcome-maps.ts";
import { gate } from "./lib/lean-direct-gate-harness.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ROOTS, defaultSpec, runPublish } from "./lib/lean-publish-fixture.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const OLD = "FAILED tests/old.py::old - AssertionError";
const NEW = "FAILED tests/new.py::new - AssertionError";
const OLD2 = "FAILED tests/old2.py::old2 - AssertionError";

// Every head failure is also at the base: the leg passes, and the excuse is visible on every surface.
{
  const r = await gate(
    {
      "fast@head": { code: 1, out: OLD },
      "fast@base": { code: 1, out: OLD },
    },
    { tierRedAtBase: true },
  );
  assert(r.verify.verdict === "green", `(excused) the repeated base red still passes the leg (${r.verify.verdict})`);
  const reason = String(r.verify.reason);
  assert(reason.includes("pre-existing") && reason.includes(OLD), `(excused) the reason names the pre-existing failure (${reason})`);
  const record = r.verify as unknown as {
    preexistingFailures?: Record<string, { names: string[]; total: number }>;
  };
  assert(
    record.preexistingFailures?.fast?.names.includes(OLD) === true &&
      record.preexistingFailures.fast.total === 1,
    `(excused) the verification record names the failure (${JSON.stringify(record.preexistingFailures)})`,
  );
  assert(JSON.stringify(r.reloaded).includes(OLD), "(excused) the persisted record keeps the disclosure");
}

// An unreadable-only tier names no failure to the classifier, so it cannot be excused.
{
  const r = await gate(
    {
      "fast@head": { code: 1, out: "E501 line too long" },
      "fast@base": { code: 1, out: "E501 line too long" },
    },
    { tierRedAtBase: true },
  );
  assert(
    r.verify.verdict === "red" &&
      String(r.verify.reason).includes("base excuse refused") &&
      r.reloaded.preexistingFailures === undefined,
    "(unclassified) identical raw output without a classifier-read failure stays red",
  );
}

// A second failure at the head is not excused by the one failure the base also had.
{
  const r = await gate(
    {
      "fast@head": { code: 1, out: `${OLD}\n${NEW}` },
      "fast@base": { code: 1, out: OLD },
    },
    { tierRedAtBase: true },
  );
  const reason = String(r.verify.reason);
  assert(r.verify.verdict === "red", `(head-only) a head-only failure keeps the leg red (${r.verify.verdict})`);
  assert(reason.includes(NEW) && !reason.includes("every leg that ran passed"), `(head-only) the reason does not claim a clean run (${reason})`);
  assert(r.verify.tierRed === undefined, "(head-only) a base-red tier is not mislabeled as a base-green break");
}

// Every excused failure, not just the first one, reaches all three disclosures.
{
  const both = `${OLD}\n${OLD2}`;
  const r = await gate(
    {
      "fast@head": { code: 1, out: both },
      "fast@base": { code: 1, out: both },
    },
    { tierRedAtBase: true },
  );
  assert(r.verify.verdict === "green", `(multiple) identical base failures still pass (${r.verify.verdict})`);
  for (const name of [OLD, OLD2]) {
    assert(String(r.verify.reason).includes(name), `(multiple) the reason names ${name}`);
    assert(r.reloaded.preexistingFailures?.fast?.names.includes(name) === true, `(multiple) the record names ${name}`);
  }
}

// The comparison is one-way for the direct gate: base-only output does not invent a head failure.
{
  const r = await gate(
    {
      "fast@head": { code: 1, out: OLD },
      "fast@base": { code: 1, out: `${OLD}\n${NEW}` },
    },
    { tierRedAtBase: true },
  );
  assert(r.verify.verdict === "green", `(base-only) a base-only failure does not keep the leg red (${r.verify.verdict})`);
  assert(r.reloaded.preexistingFailures?.fast?.names.includes(OLD) === true, "(base-only) the head failure is still disclosed");
  assert(r.reloaded.preexistingFailures?.fast?.names.includes(NEW) !== true, "(base-only) a base-only failure is not named as a head failure");
}

// A base-green tier is a head-only red even when another tier was excused.
{
  const r = await gate(
    {
      "fast@head": { code: 1, out: `${OLD}\n${NEW}` },
      "fast@base": { code: 0, out: "" },
    },
    { tierRedAtBase: false },
  );
  assert(r.verify.verdict === "red", `(base-green) a new failure stays red (${r.verify.verdict})`);
  assert(r.verify.tierRed?.name === "fast", `(base-green) the head-only tier is identified (${JSON.stringify(r.verify.tierRed)})`);
  assert(!String(r.verify.reason).includes("every leg that ran passed"), "(base-green) the reason does not claim a clean run");
}

// Publish renders the structured disclosure, and a red direct gate never becomes a green claim.
{
  const r = await runPublish({
    issue: 3263,
    spec: defaultSpec(),
    noPush: true,
    directVerify: {
      verdict: "green",
      reason: `every leg that ran passed; pre-existing: ${OLD}; ${OLD2}`,
      preexistingFailures: {
        fast: { cmd: "lint", names: [OLD, OLD2], total: 2, baseSha: "a".repeat(40) },
      },
    },
  });
  assert(
    r.body.includes("direct gate green") &&
      r.body.includes("## Pre-existing") &&
      r.body.includes(OLD) &&
      r.body.includes(OLD2),
    "(publish) the PR keeps the green claim and names every pre-existing failure",
  );
}
{
  const r = await runPublish({
    issue: 3264,
    spec: defaultSpec(),
    noPush: true,
    directVerify: { verdict: "red", reason: `verify.fast: ${NEW}` },
  });
  assert(!r.body.includes("direct gate green"), "(publish) a head-only red does not claim direct gate green");
}

// The direct map has the same bounded-entry rule as the other outcome maps.
{
  const preexistingFailures = Object.fromEntries(
    Array.from({ length: RECORD_MAX_ENTRIES + 1 }, (_, i) => [
      `tier${i}`,
      { cmd: "lint", names: [OLD], total: 1, baseSha: "a".repeat(40) },
    ]),
  );
  assert(
    directVerifyProblem({
      verdict: "green",
      verifiedHead: "b".repeat(40),
      reason: "ok",
      preexistingFailures,
    }) !== undefined,
    "(record bound) an unbounded tier map is refused",
  );
}

cleanupRoots();
for (const root of ROOTS) rmSync(root, { recursive: true, force: true });
process.exit(failures());
