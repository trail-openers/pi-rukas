#!/usr/bin/env bun
/**
 * The frozen-test route's retirement, proved by the file set rather than by a total.
 *
 * A count of removed lines says nothing about which modules are gone: a PR that deleted an
 * unrelated fixture would print the same figure with the route still wired. So the retirement
 * is asserted on which FILES are gone, which switch names no longer exist anywhere in the
 * source, and which shared modules must survive it (the direct route and the reporting code
 * import them). The checks read the tree as text and import nothing, so this file runs on the
 * base tree and on the retired one.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const SRC = path.resolve(import.meta.dirname, "..", "src");

const RETIRED_MODULES = [
  "lean/specify.ts",
  "lean/specify-attempt.ts",
  "lean/specify-run.ts",
  "lean/specify-prompt.ts",
  "lean/specify-preflight.ts",
  "lean/specify-preflight-write.ts",
  "lean/specify-commit.ts",
  "lean/specify-format.ts",
  "lean/specify-reask.ts",
  "lean/build.ts",
  "lean/build-dispatch.ts",
  "lean/build-blocked.ts",
  "lean/build-prompt.ts",
  "lean/build-reasons.ts",
  "lean/challenge.ts",
  "lean/challenge-dispatch.ts",
  "lean/challenge-prompt.ts",
  "lean/challenge-types.ts",
  "lean/freeze-check.ts",
  "lean/repair.ts",
  "lean/verify-frozen.ts",
  "lean/verify-frozen-defect.ts",
  "lean/submit-tests-extract.ts",
  "lean/pre-verify-share.ts",
  "lean/pre-verify-share-switch.ts",
  "lean-log.ts",
  "lean-direct-first-switch.ts",
  "lean/preflight-probe-switch.ts",
  "lean-specify-preserves-switch.ts",
  "lean-oracle-repair-switch.ts",
  "lean-blocked-single-claim-switch.ts",
  "specify-preserves.ts",
  "oracle-repair-dispatch.ts",
];

// Live code the direct route and the reporting step still import: the retirement must not take it.
const SHARED_MODULES = [
  "lean/specify-capture.ts",
  "lean/specify-proof.ts",
  "lean/specify-reset.ts",
  "lean/specify-tree.ts",
  "lean/specify-path.ts",
  "lean/build-git.ts",
  "lean/build-normalise.ts",
];

const RETIRED_SWITCHES = [
  "PI_ENSEMBLE_LEAN_SPECIFY_PRESERVES",
  "PI_ENSEMBLE_LEAN_ORACLE_REPAIR",
  "PI_ENSEMBLE_LEAN_BLOCKED_SINGLE_CLAIM",
  "PI_ENSEMBLE_LEAN_DIRECT_FIRST",
  "PI_ENSEMBLE_LEAN_PRE_VERIFY_SHARE",
  "PI_ENSEMBLE_LEAN_BUILD_REASK",
  "PI_ENSEMBLE_LEAN_PREFLIGHT_PROBE_CONTAIN",
  "freezeCheck",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts"))
    .map((f) => path.join(dir, f));
}

for (const rel of RETIRED_MODULES) {
  assert(!existsSync(path.join(SRC, rel)), `src/${rel} is deleted with the frozen-test route`);
}
for (const rel of SHARED_MODULES) {
  assert(existsSync(path.join(SRC, rel)), `src/${rel} stays: the direct route imports it`);
}

const files = sourceFiles(SRC).map((f) => [f, readFileSync(f, "utf8")] as const);
for (const name of RETIRED_SWITCHES) {
  const holders = files.filter(([, text]) => text.includes(name)).map(([f]) => path.relative(SRC, f));
  assert(holders.length === 0, `${name} is read nowhere in src (${holders.join(", ") || "none"})`);
}
const gapKind = files.filter(([, text]) => text.includes("red-test-gap")).map(([f]) => path.relative(SRC, f));
assert(gapKind.length === 0, `the red-test-gap failure kind is gone from src (${gapKind.join(", ") || "none"})`);

process.exit(failures() === 0 ? 0 : 1);
