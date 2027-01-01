#!/usr/bin/env bun
import assert from "node:assert/strict";
import { cleanupRigs, landRig } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

try {
  const outcomes: string[] = [];
  const closed: unknown[] = [];
  for (const forge of ["github", "gitlab"] as const) {
    const rig = await landRig({ forge });
    rig.forge.patch({
      merged: true,
      row: forge === "github" ? { headRefOid: "e".repeat(40) } : { sha: "e".repeat(40) },
    });
    const outcome = await rig.land();
    outcomes.push(outcome.kind);
    closed.push(rig.forge.read().closed);
  }
  assert.deepEqual(
    outcomes,
    ["refused", "refused"],
    "an already merged PR at a different head is not this run's verified landing on either forge",
  );
  assert.deepEqual(closed, [undefined, undefined], "a refused landing does not close the issue");
} finally {
  cleanupRigs();
  cleanupRoots();
}
