#!/usr/bin/env bun
/** Edge cases for the direct gate's complete, evidence-matched baseline disclosure. */
import { directBaselineExcuse } from "../src/lean-direct-baseline.ts";
import { buildDirectVerify } from "../src/lean-direct-fields.ts";
import { publishBody } from "../src/lean/publish-body.ts";
import { gate } from "./lib/lean-direct-gate-harness.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const OLD = "FAILED tests/old.py::old - AssertionError";
const RAW = "E501 line too long";

// A recognised failure anchors the excuse, but every other comparable head line is disclosed too.
{
  const both = `${OLD}\n${RAW}`;
  const r = await gate(
    {
      "fast@head": { code: 1, out: both },
      "fast@base": { code: 1, out: both },
    },
    { tierRedAtBase: true },
  );
  assert(r.verify.verdict === "green", `(mixed) identical mixed output still passes (${r.verify.verdict})`);
  for (const name of [OLD, RAW]) {
    assert(String(r.verify.reason).includes(name), `(mixed) the reason names ${name}`);
    assert(r.reloaded.preexistingFailures?.fast?.names.includes(name) === true, `(mixed) the record names ${name}`);
  }
}

// The same mixed shape with a head-only raw line is not excused.
{
  const r = await gate(
    {
      "fast@head": { code: 1, out: `${OLD}\n${RAW}` },
      "fast@base": { code: 1, out: OLD },
    },
    { tierRedAtBase: true },
  );
  assert(r.verify.verdict === "red", `(mixed-head-only) an unread head-only line keeps the leg red`);
  assert(!String(r.verify.reason).includes("every leg that ran passed"), "(mixed-head-only) no clean-run claim");
}

// The confirmed head and base exit statuses must describe the same failure mode.
{
  const r = directBaselineExcuse({
    tierName: "fast",
    cmd: "lint",
    baseSha: "a".repeat(40),
    probe: { status: "red", exitCode: 2 },
    headExitCode: 1,
    headStream: OLD,
    baseStream: OLD,
    headRoot: "/tmp/pi-rukas-3263-edge/head",
    repoRoot: "/tmp/pi-rukas-3263-edge/repo",
    issue: 99,
  });
  assert(r.kind === "refused" && r.why.includes("exited"), `(exit) differing exit codes refuse the excuse (${JSON.stringify(r)})`);
}

// Complete disclosure has no lossy fold, name cap, or reason clip. These names also share their
// first 200 characters, so deduplicating after folding would collapse all of them.
const names = Array.from(
  { length: 21 },
  (_, i) => `FAILED tests/${"x".repeat(210)}${String(i).padStart(2, "0")}.py::test - AssertionError`,
);
{
  const both = names.join("\n");
  const r = await gate(
    {
      "fast@head": { code: 1, out: both },
      "fast@base": { code: 1, out: both },
    },
    { tierRedAtBase: true },
  );
  assert(r.verify.verdict === "green", `(complete) identical base failures still pass (${r.verify.verdict})`);
  const record = r.reloaded.preexistingFailures?.fast;
  assert(record?.total === names.length && record.names.length === names.length, `(complete) the record keeps every name and the true count (${JSON.stringify(record)})`);
  for (const name of names) {
    assert(String(r.verify.reason).includes(name), `(complete) the reason names ${name.slice(-30)}`);
    assert(record?.names.includes(name) === true, `(complete) the record names ${name.slice(-30)}`);
  }
  const body = publishBody({
    issue: 3265,
    spec: defaultSpec(),
    directGreen: "direct gate green",
    preexistingFailures: r.reloaded.preexistingFailures,
    draft: true,
    version: "test",
    models: {},
    baseSha: "a".repeat(40),
    head: "b".repeat(40),
  });
  for (const name of names)
    assert(body.includes(name), `(complete) the PR names ${name.slice(-30)}`);
}

// A project-controlled tier named __proto__ is an own disclosure entry, not a prototype write.
{
  const entry = { cmd: "lint", names: [OLD], total: 1, baseSha: "a".repeat(40) };
  const value = {
    verdict: "green",
    verifiedHead: "b".repeat(40),
    reason: `pre-existing: ${OLD}`,
    preexistingFailures: Object.fromEntries([["__proto__", entry]]),
  };
  const built = buildDirectVerify(value);
  assert(
    Object.getOwnPropertyDescriptor(built.preexistingFailures ?? {}, "__proto__")?.value !== undefined,
    "(proto) the tier survives as an own record entry",
  );
}

cleanupRoots();
process.exit(failures());
