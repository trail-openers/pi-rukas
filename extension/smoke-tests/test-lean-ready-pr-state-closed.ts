#!/usr/bin/env bun
/**
 * test-lean-ready-pr-state-closed — a closed PR without a grant is named at `land`: a row of
 * `test-lean-ready-pr-state-log.ts`, a file of its own for more room under the time limit (the
 * `-log` file read at most 10 s on CI after #3254; this keeps a busy runner further from 30 s).
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { refusedLate } from "./lib/lean-ready-pr-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

// ── with no grant: the closed PR is named too.
await refusedLate(
  assert,
  "a closed PR and no grant",
  { state: "CLOSED" },
  /autoMerge: false.*CLOSED/,
  false,
);

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
