#!/usr/bin/env bun
/**
 * test-lean-ready-pr-state — a PR the run marked ready is reported ready, and only then: the clean rows
 * on GitHub (the merge is left to a person).
 *
 * The rows drive the production verb, engine, handlers and forge adapter over the fake forge CLIs. What the
 * run says (`prState`, `cap`, the handback comment) is held against what the forge holds. The other rows
 * are in the `-mark`, `-draft`, `-late`, `-closed` and `-log` files beside it, each short enough for the
 * time limit of one file.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanRow } from "./lib/lean-ready-pr-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

// ── the merge is a person's: exit 10, ready, awaiting-human-merge, and a comment that says the same.
await cleanRow(assert, "autoMerge false", {}, "autoMerge: false");
await cleanRow(
  assert,
  "PI_ENSEMBLE_LEAN_MERGE=never",
  { autoMerge: true, env: { PI_ENSEMBLE_LEAN_MERGE: "never" } },
  "--merge never",
);

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
