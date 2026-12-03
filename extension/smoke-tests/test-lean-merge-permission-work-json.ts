#!/usr/bin/env bun
/**
 * lean/land — who may say that a run merges (#2676): what `.pi/work.json` says, and the
 * direct route, which never lands.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs, walk } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import {
  YES,
  NO,
  granting,
  forbidding,
  json,
  rigFor,
  md,
  driveRows,
} from "./lib/lean-merge-permission-rig.ts";

const { assert, failures } = makeAssert();

await driveRows(assert, [
  // ── .pi/work.json ──────────────────────────────────────────────────────────
  ["--merge allowed, autoMerge false", { caller: "allowed", workJson: json({ autoMerge: false }) }, false, 0, /autoMerge: false/],
  ["autoMerge true", { workJson: json({ autoMerge: true }) }, true, 0, /autoMerge: true/],
  ["autoMerge true, forbidding prose is not asked", { workJson: json({ autoMerge: true }), base: md(NO), judge: forbidding }, true, 0, /autoMerge: true; project prose not consulted/],
  ["autoMerge false beats granting prose", { workJson: json({ autoMerge: false }), base: md(YES), judge: granting }, false, 0, /autoMerge: false/],
  ["invalid work.json, --merge allowed", { caller: "allowed", workJson: json({ autoMerge: "yes" }) }, false, 0, /could not be read/],
  ["unparsable work.json", { workJson: "{" }, false, 0, /could not be read/],
]);

// ── the direct route still cannot land ─────────────────────────────────────
{
  const { rig } = await rigFor("github", { caller: "allowed", workJson: json({ autoMerge: true }) });
  rig.handlers.direct = async () => ({ kind: "delivered", directHead: git(rig.wt, "rev-parse", "HEAD") });
  const r = await rig.drive({ directFirst: true, callerMerge: "allowed" });
  assert(
    !rig.forge.read().merged && r.state === "handed-back" && r.run.steps.some((s) => s.state === "direct"),
    `direct route, --merge allowed: never merged (${walk(r.run)})`,
  );
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
