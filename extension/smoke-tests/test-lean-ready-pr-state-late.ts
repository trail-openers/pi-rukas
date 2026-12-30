#!/usr/bin/env bun
/** test-lean-ready-pr-state-late — the rows where `land` refuses at the last moment, granted or not. */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { OTHER, refusedLate } from "./lib/lean-ready-pr-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

const OID = { headRefOid: OTHER };
await refusedLate(assert, "a moved head", OID, /the PR head b{12} is not the verified head/);
const RED = { mergeStateStatus: "UNSTABLE", bucket: "fail" };
await refusedLate(assert, "failing checks", RED, /checks failing: ci/);
await refusedLate(assert, "a conflict", { mergeStateStatus: "DIRTY" }, /DIRTY/);
await refusedLate(assert, "a draft", { mergeStateStatus: "DRAFT", isDraft: true }, /DRAFT/);

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
