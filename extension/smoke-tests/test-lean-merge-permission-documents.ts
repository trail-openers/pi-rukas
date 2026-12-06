#!/usr/bin/env bun
/**
 * lean/land — who may say that a run merges (#2676): the branch grants nothing, and a change
 * to a rules document waits for a person.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs } from "./lib/lean-land-review-rig.ts";
import { YES, driveRows, granting, json, md } from "./lib/lean-merge-permission-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

await driveRows(assert, [
  // ── the branch grants nothing ──────────────────────────────────────────────
  [
    "autoMerge only on the branch",
    { change: { ".pi/work.json": json({ autoMerge: true }) } },
    false,
    0,
    /nothing states/,
  ],
  ["prose only on the branch", { change: md(YES), judge: granting }, false, 0, /nothing states/],
  // ── held for a person, whatever grants it ──────────────────────────────────
  ["changes AGENTS.md", { caller: "allowed", change: md("New rules.") }, false, 0, /AGENTS\.md/],
  [
    "deletes nothing but adds CLAUDE.md",
    { caller: "allowed", change: { "CLAUDE.md": "x\n" } },
    false,
    0,
    /CLAUDE\.md/,
  ],
  [
    "changes agents.md in another case",
    { caller: "allowed", change: { "agents.md": "x\n" } },
    false,
    0,
    /agents\.md/,
  ],
  [
    "a nested AGENTS.md is not the root one",
    { caller: "allowed", change: { "pkg/AGENTS.md": "x\n" } },
    true,
    0,
    /--merge allowed/,
  ],
]);

cleanupRigs();
cleanupRoots();
process.exit(failures());
