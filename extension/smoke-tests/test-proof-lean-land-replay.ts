#!/usr/bin/env bun
import assert from "node:assert/strict";
import { cleanupRigs, landRig } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

try {
  for (const forge of ["github", "gitlab"] as const) {
    const rig = await landRig({ forge });
    rig.forge.patch({ issueCloseFails: true });
    const first = await rig.land();
    assert.equal(first.issueClose, "close-failed");
    const mergeCount = () =>
      rig.forge.read().calls.filter(
        (call) =>
          (call[0] === "gh" && call[1] === "pr" && call[2] === "merge") ||
          (call[0] === "glab" && call[1] === "mr" && call[2] === "merge"),
      ).length;
    assert.equal(mergeCount(), 1);
    rig.forge.patch({ issueCloseFails: false });
    const replay = await rig.land();
    assert.equal(
      replay.kind,
      "merged",
      "AC2 replay must retry the post-merge issue backstop after a transient close failure",
    );
    assert.equal(replay.issueClose, "closed-by-landing");
    assert.equal(rig.forge.read().closed, true);
    assert.equal(rig.forge.read().comments.length, 1);
    assert.equal(mergeCount(), 1, "a replay must not issue a second merge");
  }
} finally {
  cleanupRigs();
  cleanupRoots();
}
