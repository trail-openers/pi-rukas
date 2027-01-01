#!/usr/bin/env bun
/**
 * Execute the assertion helper through the real verify loop. The dead-form
 * control must stay green (and print its planted row); the fixed form must
 * exit non-zero. Thus the proof fails if either arm stops distinguishing them.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { runLoop } from "./lib/verify-loop-timing-harness.ts";

const { assert, failures } = makeAssert();
const fixtures = path.join(import.meta.dirname, "fixtures", "assert-exit-code");
const dead = path.join(fixtures, "fixture-assert-dead-form.ts");
const fixed = path.join(fixtures, "fixture-assert-fixed-form.ts");

// The proof fixture uses makeAssert directly, not assert-rig's ledger-aware
// assert. Pin that boundary so a future folding window cannot forgive its row.
const sources = [dead, fixed].map((file) => readFileSync(file, "utf8"));
assert(
  sources.every((src) => !src.includes("foldingRows(") && !src.includes("noteFailure(")),
  "both planted rows are outside every failure-ledger forgiveness window",
);

const oldForm = runLoop([dead]);
assert(oldForm.status === 0, `the old arity form is the zero-exit control (got ${oldForm.status})`);
assert(
  `${oldForm.stdout}\n${oldForm.stderr}`.includes("planted failing row: arity control"),
  "the old-form control really printed its planted failing row",
);

const fixedForm = runLoop([fixed]);
assert(fixedForm.status === 1, `the fixed exit idiom fails on a planted row (got ${fixedForm.status})`);
assert(
  `${fixedForm.stdout}\n${fixedForm.stderr}`.includes("planted failing row: fixed form"),
  "the fixed-form run really printed its planted failing row",
);

process.exit(failures());
