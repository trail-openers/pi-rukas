#!/usr/bin/env bun
import assert from "node:assert/strict";
import { cleanUp, glMrChecking, run } from "./lib/lean-ci-recorder.ts";

const mergeBase = "a".repeat(40);
const oldTargetHead = "c".repeat(40);
const newTargetHead = "e".repeat(40);
try {
  const result = await run({
    full: "true",
    forge: "gitlab",
    baseHead: newTargetHead,
    mr: (head) => ({
      ...glMrChecking(head, "conflict"),
      has_conflicts: true,
      target_branch: "main",
      diff_refs: {
        head_sha: head,
        base_sha: mergeBase,
        start_sha: oldTargetHead,
      },
    }),
  });
  const reason = result.outcome?.reason ?? "";
  assert.match(
    reason,
    new RegExp(`conflicts with its base at ${newTargetHead}`),
    `the restart must name the target branch head, not the merge base (${result.threw?.message ?? reason})`,
  );
  assert.doesNotMatch(
    reason,
    new RegExp(mergeBase),
    `the merge base must not be presented as the new restart base (${reason})`,
  );
  assert.doesNotMatch(
    reason,
    new RegExp(oldTargetHead),
    `the target head from before the push must not be presented as the new base (${reason})`,
  );
} finally {
  cleanUp();
}
