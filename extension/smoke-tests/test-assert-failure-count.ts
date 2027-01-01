#!/usr/bin/env bun
/** Execute the failure-count exit idiom through the real verify loop. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import { runLoop } from "./lib/verify-loop-timing-harness.ts";

const fixtures = path.join(import.meta.dirname, "fixtures", "verify-loop");
const fixed = path.join(fixtures, "fixture-assert-failure-count.ts");
const mutant = path.join(fixtures, "fixture-assert-failure-count-mutant.ts");
const fixedSource = readFileSync(fixed, "utf8");
const mutantSource = readFileSync(mutant, "utf8");
for (const [name, source] of [
  ["fixed", fixedSource],
  ["mutant", mutantSource],
] as const) {
  assert(
    !source.includes("foldingRows") && !source.includes("noteFailure"),
    `the ${name} planted row is outside every failure-ledger folding window`,
  );
}

const fixedRun = runLoop([fixed]);
const fixedOutput = `${fixedRun.stdout}\n${fixedRun.stderr}`;
assert(
  fixedRun.status === 1,
  `a planted failing row exits 1 through the documented idiom (got ${fixedRun.status})`,
);
assert(
  fixedOutput.includes("✗ planted failure-count row"),
  "the fixed run prints its planted failing row",
);

const mutantRun = runLoop([mutant]);
const mutantOutput = `${mutantRun.stdout}\n${mutantRun.stderr}`;
assert(
  mutantRun.status === 0,
  `the old length-read mutant is always-false and exits 0 (got ${mutantRun.status})`,
);
assert(
  mutantOutput.includes("✗ planted failure-count mutant row"),
  "the mutant run prints its planted failing row",
);

process.exit(exit);
