#!/usr/bin/env bun
/**
 * lean/land — a run merges only a head its own review completed on (#2795): a review that stopped or left a
 * blocking finding holds the landing on both forges.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs, landRig } from "./lib/lean-land-review-rig.ts";
import { blockingFinding, cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { type Forge, type Review, stopped, fixed, assertHeld } from "./lib/lean-land-needs-review-rig.ts";

const { assert, failures } = makeAssert();

// ── the held rows a real review reaches, on both forges ────────────────────
const rows: [string, Review, RegExp][] = [
  ["stopped after the fix", stopped, /review stopped.*minutes budget 30 exceeded/s],
  [
    "blocking finding left",
    fixed([blockingFinding({ title: "the fix introduced this" })]),
    /left 1 blocking finding/,
  ],
];
for (const forge of ["github", "gitlab"] as Forge[])
  for (const [name, review, why] of rows) {
    const rig = await landRig({ forge, review });
    assertHeld(assert, `${forge}, ${name}`, rig, await rig.drive(), why);
  }

cleanupRigs();
cleanupRoots();
process.exit(failures());
