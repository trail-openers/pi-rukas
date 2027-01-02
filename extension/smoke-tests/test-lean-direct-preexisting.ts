#!/usr/bin/env bun
/** The direct gate compares failures with the base and discloses every excused one. */
import { directBaselineExcuse, directRosterBaseline } from "../src/lean-direct-baseline.ts";
import { buildDirectVerify, directVerifyProblem } from "../src/lean-direct-fields.ts";
import { gate } from "./lib/lean-direct-gate-harness.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ROOTS, defaultSpec, runPublish } from "./lib/lean-publish-fixture.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { rmSync } from "node:fs";

const { assert, failures } = makeAssert();
const OLD = "FAILED tests/old.py::old - AssertionError";
const OLD2 = "FAILED tests/old2.py::old2 - AssertionError";
const NEW = "FAILED tests/new.py::new - AssertionError";

// Every head failure is also at the base: the leg passes, and the excuse is visible on every surface.
{
  const both = `${OLD}\n${OLD2}`;
  const r = await gate(
    {
      "fast@head": { code: 1, out: both },
      "fast@base": { code: 1, out: both },
    },
    { tierRedAtBase: true },
  );
  assert(r.verify.verdict === "green", `(excused) ${r.verify.verdict}: ${r.verify.reason}`);
  for (const name of [OLD, OLD2]) {
    assert(String(r.verify.reason).includes(name), `(excused) the reason names ${name}`);
    assert(r.reloaded.preexistingFailures?.fast?.names.includes(name) === true, `(excused) the record names ${name}`);
  }
  assert(!String(r.verify.reason).includes("every leg that ran passed"), "(excused) no unqualified all-passed claim");
}

// The durable disclosure is complete: it does not fold long names or cap the list at CI's excerpt size.
{
  const names = Array.from(
    { length: 21 },
    (_, i) => `FAILED tests/${"x".repeat(210)}${String(i).padStart(2, "0")}.py::test - AssertionError`,
  );
  const both = names.join("\n");
  const r = await gate(
    {
      "fast@head": { code: 1, out: both },
      "fast@base": { code: 1, out: both },
    },
    { tierRedAtBase: true },
  );
  const record = r.reloaded.preexistingFailures?.fast;
  assert(r.verify.verdict === "green", `(complete) ${r.verify.verdict}`);
  assert(record?.names.length === names.length && record.total === names.length, `(complete) ${JSON.stringify(record)}`);
  assert(names.every((name) => String(r.verify.reason).includes(name)), "(complete) every name reaches the reason");
}

// Only classifier-read failures are disclosure; shared raw output remains comparison evidence.
{
  const raw = "E501 line too long";
  const pass = "PASSED tests/new.py::new";
  const both = `${OLD}\n${raw}\n${pass}`;
  const r = await gate(
    {
      "fast@head": { code: 1, out: both },
      "fast@base": { code: 1, out: both },
    },
    { tierRedAtBase: true },
  );
  const names = r.reloaded.preexistingFailures?.fast?.names ?? [];
  assert(r.verify.verdict === "green", `(mixed) ${r.verify.verdict}`);
  assert(names.includes(OLD) && !names.includes(raw), `(mixed) ${JSON.stringify(names)}`);
  assert(!names.includes(pass) && !String(r.verify.reason).includes(pass), "(mixed) passing line is not disclosed as a failure");
  assert(!String(r.verify.reason).includes(raw), "(mixed) raw output is not published as a failure name");
}

// An unread-only red has no failure name to disclose and therefore stays red.
{
  const raw = "E501 line too long";
  const r = await gate(
    {
      "fast@head": { code: 1, out: raw },
      "fast@base": { code: 1, out: raw },
    },
    { tierRedAtBase: true },
  );
  assert(r.verify.verdict === "red", `(raw only) ${r.verify.verdict}: ${r.verify.reason}`);
  assert(String(r.verify.reason).includes("base excuse refused"), "(raw only) the refusal is disclosed");
  assert(r.reloaded.preexistingFailures?.fast === undefined, "(raw only) no false excused record");
}

// An unclassified head-only line beside a classified one still keeps the tier red.
{
  const raw = "E501 line too long";
  const r = await gate(
    {
      "fast@head": { code: 1, out: `${OLD}\n${raw}` },
      "fast@base": { code: 1, out: OLD },
    },
    { tierRedAtBase: true },
  );
  assert(r.verify.verdict === "red", `(head-only raw) ${r.verify.verdict}`);
  assert(r.reloaded.preexistingFailures?.fast === undefined, "(head-only raw) no false disclosure");
}

// The roster arm discloses shared ids, and keeps a head-only id red beside them.
{
  const shared = await gate({
    "roster@head": { code: 1, failing: ["a"] },
    "roster@base": { code: 1, failing: ["a"] },
    "full@head": { code: 0 },
  });
  assert(shared.verify.verdict === "green", `(roster shared) ${shared.verify.verdict}`);
  assert(String(shared.verify.reason).includes("t::a"), "(roster shared) the reason names the id");
  assert(
    shared.reloaded.preexistingFailures?.roster?.names.includes("t::a") === true,
    "(roster shared) the record names the id",
  );

  const mixed = await gate({
    "roster@head": { code: 1, failing: ["a", "b"] },
    "roster@base": { code: 1, failing: ["a"] },
    "full@head": { code: 0 },
  });
  assert(mixed.verify.verdict === "red", `(roster mixed) ${mixed.verify.verdict}`);
  assert(
    String(mixed.verify.reason).includes("t::a") && String(mixed.verify.reason).includes("t::b"),
    "(roster mixed) the reason names shared and head-only ids",
  );
  assert(
    mixed.reloaded.preexistingFailures?.roster?.names.includes("t::a") === true &&
      mixed.reloaded.preexistingFailures?.roster?.names.includes("t::b") !== true,
    "(roster mixed) only the shared id is recorded as pre-existing",
  );
}

// A red roster keeps its shared disclosure beside another excused tier.
{
  const r = await gate({
    "roster@head": { code: 1, failing: ["a", "b"] },
    "roster@base": { code: 1, failing: ["a"] },
    "full@head": { code: 1, out: OLD },
    "full@base": { code: 1, out: OLD },
  });
  assert(r.verify.verdict === "red", `(roster plus tier) ${r.verify.verdict}`);
  assert(
    r.reloaded.preexistingFailures?.roster?.names.includes("t::a") === true &&
      r.reloaded.preexistingFailures?.full?.names.includes(OLD) === true,
    `(roster plus tier) ${JSON.stringify(r.reloaded.preexistingFailures)}`,
  );
}

// A shared roster id that cannot be persisted safely keeps the roster leg red.
{
  const bad = `t::${"x".repeat(210)}\u0007`;
  const r = await gate({
    "roster@head": { code: 1, failing: [bad] },
    "roster@base": { code: 1, failing: [bad] },
    "full@head": { code: 0 },
  });
  assert(r.verify.verdict === "red", `(roster invalid) ${r.verify.verdict}: ${r.verify.reason}`);
  assert(r.reloaded.preexistingFailures?.roster === undefined, "(roster invalid) no invalid disclosure");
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
  assert(r.verify.verdict === "red", `(head-only) ${r.verify.verdict}`);
  assert(reason.includes(NEW) && reason.includes("base excuse refused"), `(head-only) ${reason}`);
  assert(r.verify.preexistingFailures?.fast === undefined, "(head-only) no false pre-existing record");
}

// The comparison is one-way: a failure printed only by the base is not a head failure.
{
  const r = await gate(
    {
      "fast@head": { code: 1, out: OLD },
      "fast@base": { code: 1, out: `${OLD}\n${NEW}` },
    },
    { tierRedAtBase: true },
  );
  assert(r.verify.verdict === "green", `(base-only) ${r.verify.verdict}`);
  assert(r.reloaded.preexistingFailures?.fast?.names.includes(OLD) === true, "(base-only) head failure disclosed");
  assert(r.reloaded.preexistingFailures?.fast?.names.includes(NEW) !== true, "(base-only) base-only failure not disclosed");
}

// A base-green tier remains a head-only red, even when another tier was excused.
{
  const r = await gate(
    {
      "fast@head": { code: 1, out: `${OLD}\n${NEW}` },
      "fast@base": { code: 0, out: "" },
    },
    { tierRedAtBase: false },
  );
  assert(r.verify.verdict === "red", `(base-green) ${r.verify.verdict}`);
  assert(r.verify.tierRed?.name === "fast", `(base-green) ${JSON.stringify(r.verify.tierRed)}`);
}

// A residue-only first red cannot disappear behind a more informative confirming run.
{
  const r = await gate(
    {
      "fast@head": { code: 1, out: "Command failed: lint" },
      "fast@base": { code: 1, out: OLD },
    },
    { after: { "fast@head": { code: 1, out: OLD } }, tierRedAtBase: true },
  );
  assert(r.verify.verdict !== "green", `(unconfirmed) ${JSON.stringify(r.verify)}`);
}

// The same text with different exit statuses is not the same failure mode.
{
  const r = directBaselineExcuse({
    tierName: "fast",
    cmd: "lint",
    baseSha: "a".repeat(40),
    probe: { status: "red", exitCode: 2 },
    headExitCode: 1,
    headStream: OLD,
    baseStream: OLD,
    headRoot: "/tmp/pi-rukas-3263/head",
    repoRoot: "/tmp/pi-rukas-3263/repo",
    issue: 99,
  });
  assert(r.kind === "refused" && r.why.includes("exited"), `(exit) ${JSON.stringify(r)}`);
}

// An invalid complete roster disclosure refuses the excuse instead of disappearing on reload.
{
  const bad = `t::${"x".repeat(210)}\u0007`;
  const built = {
    status: "roster",
    record: {
      baseSha: "a".repeat(40),
      files: ["tests/t.py"],
      passed: ["t::b"],
      failed: [bad.slice(0, 200)],
      baseFailed: [bad.slice(0, 200)],
      total: 2,
      baseTotal: 2,
    },
    preexisting: [bad],
  } as never;
  const r = directRosterBaseline(built, "pytest");
  assert(
    r.record === undefined && r.reason.includes("base excuse refused"),
    `(roster control) ${JSON.stringify(r)}`,
  );
  assert(
    (r as { problem?: string }).problem?.includes("control character") === true,
    `(roster control) ${JSON.stringify(r)}`,
  );
}

// A control character beyond the display limit still refuses an otherwise identical pair.
{
  const named = `FAILED tests/old.py::old - AssertionError ${"x".repeat(210)}\u0007`;
  const r = directBaselineExcuse({
    tierName: "fast",
    cmd: "lint",
    baseSha: "a".repeat(40),
    probe: { status: "red", exitCode: 1 },
    headExitCode: 1,
    headStream: named,
    baseStream: named,
    headRoot: "/tmp/pi-rukas-3263/control/head",
    repoRoot: "/tmp/pi-rukas-3263/control/repo",
    issue: 99,
  });
  assert(r.kind === "refused" && r.why.includes("control character"), `(control) ${JSON.stringify(r)}`);
}

// Publish renders the structured disclosure, and the record cannot hide a missing reason name.
{
  const preexistingFailures = {
    fast: { cmd: "lint", names: [OLD, OLD2], total: 2, baseSha: "a".repeat(40) },
  };
  const r = await runPublish({
    issue: 3263,
    spec: defaultSpec(),
    noPush: true,
    directVerify: {
      verdict: "green",
      reason: `all non-excused legs passed\npre-existing at base ${"a".repeat(40).slice(0, 12)} (fast): ${JSON.stringify([OLD, OLD2])}`,
      preexistingFailures,
    },
  });
  assert(r.threw === undefined, `(publish) ${r.threw?.message ?? "ok"}`);
  assert(r.body.includes("## Pre-existing") && r.body.includes(OLD) && r.body.includes(OLD2), "(publish) every excused name is printed");
  assert(r.body.includes("pre-existing failures disclosed below"), "(publish) the green claim is qualified");
  assert(
    directVerifyProblem({
      verdict: "green",
      verifiedHead: "b".repeat(40),
      reason: "all passed",
      preexistingFailures,
    }) !== undefined,
    "(record) a disclosure missing from the reason is refused",
  );
  const rebuilt = buildDirectVerify({
    verdict: "green",
    verifiedHead: "b".repeat(40),
    reason: "all passed",
    preexistingFailures: {
      fast: { cmd: "lint", names: [`bad\u0007`], total: 1, baseSha: "a".repeat(40) },
    },
  });
  assert(
    rebuilt.verdict === "red" && rebuilt.preexistingFailures === undefined,
    "(builder) an invalid disclosure cannot become an undisclosed green",
  );
  for (const reason of [`unrelated prose mentioning ${OLD}`, `${OLD} trailing text`]) {
    assert(
      directVerifyProblem({
        verdict: "green",
        verifiedHead: "b".repeat(40),
        reason,
        preexistingFailures: {
          fast: { cmd: "lint", names: [OLD], total: 1, baseSha: "a".repeat(40) },
        },
      }) !== undefined,
      `(record) a name outside a complete entry is not a disclosure: ${reason}`,
    );
  }
}

cleanupRoots();
for (const root of ROOTS) rmSync(root, { recursive: true, force: true });
process.exit(failures());
