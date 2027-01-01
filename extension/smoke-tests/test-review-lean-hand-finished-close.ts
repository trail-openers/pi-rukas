#!/usr/bin/env bun
import assert from "node:assert/strict";
import { cleanupRigs, landRig } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const previousChannel = process.env.PI_ENSEMBLE_HANDOFF_CHANNEL;
process.env.PI_ENSEMBLE_HANDOFF_CHANNEL = "forge";
try {
  const rig = await landRig({ forge: "github" });
  rig.forge.patch({
    // A hand-finished body can still use prose instead of a forge closing reference.
    prBody: "Closes the review findings on and the issue number 7",
    row: { title: "work-lean #7: fix: the work" },
  });
  const outcome = await rig.land();
  const forge = rig.forge.read();
  const issueReads = forge.calls.filter(
    (call) => call[0] === "gh" && call[1] === "issue" && call[2] === "view",
  ).length;
  assert.ok(
    issueReads > 0,
    `a merged landing must read the issue state before the backstop: ${JSON.stringify(outcome)}`,
  );
  assert.equal(
    forge.closed,
    true,
    `a merged hand-finished PR must backstop its open issue: ${JSON.stringify(outcome)}`,
  );
  assert.equal(outcome.issueClose, "closed-by-landing");
  assert.ok(
    forge.comments.some((body) => body.includes("PR #42") && body.includes("d".repeat(40))),
    "the backstop comment names the PR and merge commit",
  );
} finally {
  cleanupRigs();
  cleanupRoots();
  if (previousChannel === undefined) delete process.env.PI_ENSEMBLE_HANDOFF_CHANNEL;
  else process.env.PI_ENSEMBLE_HANDOFF_CHANNEL = previousChannel;
}
