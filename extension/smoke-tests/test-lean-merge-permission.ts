#!/usr/bin/env bun
/**
 * lean/land — who may say that a run merges (#2676): the caller's `--merge`. The other sources are
 * the sibling `test-lean-merge-permission-*.ts` files, over the same `lib/lean-merge-permission-rig.ts`.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs } from "./lib/lean-land-review-rig.ts";
import { NO, driveRows, forbidding, json, md } from "./lib/lean-merge-permission-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

await driveRows(assert, [
  // ── the caller, with no project file at all ────────────────────────────────
  [
    "no project file, --merge allowed",
    { workJson: null, caller: "allowed" },
    true,
    0,
    /caller.*--merge allowed/,
  ],
  [
    "no project file, nothing stated",
    { workJson: null },
    false,
    0,
    /a new run may merge if started with --merge allowed.*nothing states/,
  ],
  ["work.json silent, --merge allowed", { caller: "allowed" }, true, 0, /--merge allowed/],
  [
    "--merge allowed, AGENTS.md is not asked",
    { caller: "allowed", base: md(NO), judge: forbidding },
    true,
    0,
    /--merge allowed; project prose not consulted/,
  ],
  [
    "--merge allowed, CLAUDE.md is not asked",
    { caller: "allowed", base: { "CLAUDE.md": `${NO}\n` }, judge: forbidding },
    true,
    0,
    /--merge allowed; project prose not consulted/,
  ],
  [
    "--merge never beats autoMerge true",
    { caller: "never", workJson: json({ autoMerge: true }) },
    false,
    0,
    /--merge never/,
  ],
]);

cleanupRigs();
cleanupRoots();
process.exit(failures());
