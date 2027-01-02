import assert from "node:assert/strict";
import { continuePrOutcome } from "../src/headless/work-lean-continue-pr.ts";

const outcome = continuePrOutcome(7, "/tmp", {
  ok: true,
  prUrl: "https://github.com/o/r/pull/7",
  branch: "lean/issue-7",
  head: "a".repeat(40),
  verifyVerdict: "green",
  draft: true,
});

assert.equal(
  (outcome.doc as { schemaVersion?: number }).schemaVersion,
  5,
  "the existing lean continue-pr result contract must remain schema 5",
);
