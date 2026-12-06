#!/usr/bin/env bun
/**
 * lean/land — who may say that a run merges (#2676): a change to a protected path, or by an
 * author the project does not list, waits for a person whatever grants the merge.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs } from "./lib/lean-land-review-rig.ts";
import { driveRows, json } from "./lib/lean-merge-permission-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

await driveRows(assert, [
  // ── held for a person, whatever grants it ──────────────────────────────────
  [
    "changes .github",
    { workJson: json({ autoMerge: true }), change: { ".github/workflows/ci.yml": "on: push\n" } },
    false,
    0,
    /\.github/,
  ],
  ["changes .pi", { caller: "allowed", change: { ".pi/merge-authors": "x\n" } }, false, 0, /\.pi/],
  [
    "puts a file where .github belongs",
    { caller: "allowed", change: { ".github": "x\n" } },
    false,
    0,
    /\.github/,
  ],
  [
    "changes a path the project protects",
    {
      caller: "allowed",
      workJson: json({ lean: { protectedPaths: ["secrets/**"] } }),
      change: { "secrets/a.txt": "x\n" },
    },
    false,
    0,
    /secrets/,
  ],
  [
    "an author the project does not list",
    { caller: "allowed", base: { ".pi/merge-authors": "somebody-else\n" } },
    false,
    0,
    /merge-author gate/,
  ],
]);

cleanupRigs();
cleanupRoots();
process.exit(failures());
