#!/usr/bin/env bun
/**
 * lean/land — who may say that a run merges (#2676): what `.pi/work.json` says, and the
 * direct route, which never lands.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs, landRig } from "./lib/lean-land-review-rig.ts";
import {
  NO,
  YES,
  driveRows,
  forbidding,
  granting,
  json,
  md,
} from "./lib/lean-merge-permission-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

await driveRows(assert, [
  // ── .pi/work.json ──────────────────────────────────────────────────────────
  [
    "--merge allowed, autoMerge false",
    { caller: "allowed", workJson: json({ autoMerge: false }) },
    false,
    0,
    /autoMerge: false/,
  ],
  ["autoMerge true", { workJson: json({ autoMerge: true }) }, true, 0, /autoMerge: true/],
  [
    "autoMerge true, forbidding prose is not asked",
    { workJson: json({ autoMerge: true }), base: md(NO), judge: forbidding },
    true,
    0,
    /autoMerge: true; project prose not consulted/,
  ],
  [
    "autoMerge false beats granting prose",
    { workJson: json({ autoMerge: false }), base: md(YES), judge: granting },
    false,
    0,
    /autoMerge: false/,
  ],
  [
    "invalid work.json, --merge allowed",
    { caller: "allowed", workJson: json({ autoMerge: "yes" }) },
    false,
    0,
    /could not be read/,
  ],
  ["unparsable work.json", { workJson: "{" }, false, 0, /could not be read/],
]);

// ── the direct route cannot land with its switch off ───────────────────────
// The landing fixture turns the switch on for its importers, so this case clears it.
delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
{
  const rig = await landRig({ forge: "github", workJson: json({ autoMerge: true }) });
  const got = await rig.land({ callerMerge: "allowed" });
  assert(
    !rig.forge.read().merged && got.kind === "refused" && /direct landing is off \(PI_ENSEMBLE_LEAN_DIRECT_LAND\)/.test(got.reason ?? ""),
    `direct route with landing off, --merge allowed: never merged (${got.reason})`,
  );
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
