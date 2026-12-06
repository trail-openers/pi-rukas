#!/usr/bin/env bun
/**
 * lean/land — which repository the PR comes from, and the old driver's read of the same evidence.
 */
import { gatherMergeEvidence } from "../src/work-driver-merge-evidence.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs } from "./lib/lean-land-review-rig.ts";
import {
  type Forge,
  bothUnknown,
  crossed,
  driveRows,
  unknownSource,
} from "./lib/lean-land-target-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

await driveRows(assert, [
  ["another repository", crossed, undefined, /comes from another repository/],
  ["an unreadable source repository", unknownSource, undefined, /did not say which repository/],
  ["a source repository of the wrong type", bothUnknown, undefined, /did not say which repository/],
]);

// ── the old driver's read of the same evidence decides nothing new ──────────
{
  const head = "a".repeat(40);
  const ghRow = {
    mergeStateStatus: "CLEAN",
    mergeable: "MERGEABLE",
    state: "OPEN",
    headRefOid: head,
    author: { login: "x" },
  };
  const glRow = {
    iid: 42,
    state: "opened",
    merge_status: "can_be_merged",
    detailed_merge_status: "mergeable",
    has_conflicts: false,
    blocking_discussions_resolved: true,
    draft: false,
    sha: head,
    head_pipeline: { id: 5, sha: head, status: "success" },
  };
  const read = (forge: Forge, over: Record<string, unknown>) =>
    gatherMergeEvidence(
      async (cmd: string) => ({
        stdout: JSON.stringify(
          /pr checks/.test(cmd)
            ? [{ name: "ci", state: "SUCCESS", bucket: "pass" }]
            : /\/jobs/.test(cmd)
              ? [{ name: "ci", status: "success" }]
              : /\/pipelines/.test(cmd)
                ? [{ id: 5, sha: head, status: "success" }]
                : { ...(forge === "github" ? ghRow : glRow), ...over },
        ),
        stderr: "",
      }),
      "/r",
      42,
      forge,
    );
  for (const [forge, over] of [
    ["github", { baseRefName: "release", isCrossRepository: true }],
    ["gitlab", { target_branch: "release", source_project_id: 1, target_project_id: 2 }],
  ] as [Forge, Record<string, unknown>][]) {
    const silent = await read(forge, {});
    const { baseBranch, crossRepository, ...rest } = await read(forge, over);
    assert(
      silent.ok && !("baseBranch" in silent) && !("crossRepository" in silent),
      `${forge}: a row without the fields is still ok (${JSON.stringify(silent)})`,
    );
    assert(
      baseBranch === "release" &&
        crossRepository === true &&
        JSON.stringify(rest) === JSON.stringify(silent),
      `${forge}: the two facts are reported and nothing else differs (${JSON.stringify(rest)})`,
    );
  }
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
