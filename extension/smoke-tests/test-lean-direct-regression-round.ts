/**
 * smoke-tests/test-lean-direct-regression-round — a red direct gate buys no fix round.
 *
 * The direct gate is red only on what the change itself broke: a tier red at head and green at the
 * base, a roster test the base passed, or a failing `command` criterion (a red already present at the
 * base is excused). A fix round on that red used to be bought once; bench cells c42–c48 had it fire
 * in 6 of 50 cells and help in none (issue #2748), so it is retired. A red gate is telemetry only:
 * one dispatch, the first head delivered with its red and its reason on the record.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { withEnv } from "./lib/env-scope.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { PROJECT_SUITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";

const SUITE_TEST = "tests/retry_test.ts";
/** The project's own check: green at the base (no file yet), red while the source says BROKEN. */
const CHECKING_SUITE = { ...PROJECT_SUITE, fast: "! grep -q BROKEN src/retry.ts" };
const BROKEN = { "src/retry.ts": "export const retry = () => 2; // BROKEN\n" };
const FIXED = { "src/retry.ts": "export const retry = () => 2;\n" };

const ran = await withEnv(
  { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" },
  () =>
    runDirectCase({
      turns: [{ writes: BROKEN }, { writes: FIXED }],
      directFirst: true,
      maxChildren: 3,
      telemetryGate: { verify: CHECKING_SUITE, testDir: "tests" },
      suiteFiles: suiteFilesOf(SUITE_TEST),
    }),
);
const oc = ran.result.run.steps.find((s) => s.state === "direct")?.outcome;
assert.equal(oc?.kind, "delivered");
assert.equal(oc?.dispatches?.length, 1, "a red gate buys no round, though the purse has one");
assert.equal(oc?.directVerify?.verdict, "red", "the red stands as telemetry");
assert.match(String(oc?.directVerify?.reason), /verify\.fast/, "the red names its reason");
assert.doesNotMatch(String(oc?.directVerify?.reason), /regression round/);
assert.ok(readFileSync(`${ran.wt}/src/retry.ts`, "utf8").includes("BROKEN"), "first head's bytes");
assert.equal(ran.prompts.length, 1, "no second brief was sent");
console.log("  ✓ a red direct gate buys no round and delivers the first head with its red");

console.log("✓ test-lean-direct-regression-round");
