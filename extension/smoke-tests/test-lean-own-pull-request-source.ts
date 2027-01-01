#!/usr/bin/env bun
/**
 * lean/land: a pull request that comes from another repository when `land` asks is refused.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { sourceRows } from "./lib/lean-own-pr-source-rows.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

await sourceRows(
  assert,
  "another repository",
  { isCrossRepository: true },
  /comes from another repository/,
  /PR: the recorded PR is not this run's$/,
);

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
