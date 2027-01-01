#!/usr/bin/env bun
/**
 * lean/land: a pull request whose repository the forge does not say when `land` asks is refused.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { sourceRows } from "./lib/lean-own-pr-source-rows.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

await sourceRows(
  assert,
  "a repository the forge does not name",
  { isCrossRepository: null },
  /did not say which repository/,
  /PR: https:\S+ \(the forge did not say which repository it is from\)$/,
);

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
