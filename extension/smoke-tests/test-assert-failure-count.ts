#!/usr/bin/env bun
/** Execute the failure-count exit idiom through the real verify loop. */
import { spawnSync } from "node:child_process";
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

const root = path.resolve(import.meta.dirname, "../..");
const tsc = path.join(root, "extension/node_modules/typescript/bin/tsc");
const typecheck = (file: string) =>
  spawnSync(
    process.execPath,
    [
      tsc,
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--target",
      "ES2022",
      "--module",
      "ESNext",
      "--moduleResolution",
      "bundler",
      "--allowImportingTsExtensions",
      "--types",
      "node",
      "--typeRoots",
      path.join(root, "extension/node_modules/@types"),
      file,
    ],
    { cwd: root, encoding: "utf8" },
  );
const fixedTypecheck = typecheck(fixed);
assert(
  fixedTypecheck.status === 0,
  `the fixed exit idiom type-checks (got ${fixedTypecheck.status}: ${fixedTypecheck.stderr})`,
);
const mutantTypecheck = typecheck(mutant);
const mutantDiagnostics = `${mutantTypecheck.stdout}\n${mutantTypecheck.stderr}`;
assert(
  mutantTypecheck.status !== 0 &&
    mutantDiagnostics.includes("TS2365") &&
    mutantDiagnostics.includes("TS2345"),
  `the old length-read and direct-exit mutants are TypeScript errors (got ${mutantTypecheck.status}: ${mutantDiagnostics})`,
);

process.exit(exit);
