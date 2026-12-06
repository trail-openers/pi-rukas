#!/usr/bin/env bun
/**
 * lean/machine — an empty direct attempt hands back; it never falls into `specify`.
 *
 * The frozen-test route is retired, so `direct` is the only route. A direct step that
 * keeps nothing (`fell-through`) ends the run at `handback`, which names the failure
 * `direct-empty` in the result. Routing it to `specify` would resurrect the route.
 */

import { next } from "../src/lean/machine.ts";
import { INITIAL_COUNTERS, type LeanRun } from "../src/lean/state.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

function run(over: Partial<LeanRun> = {}): LeanRun {
  return {
    schema: 1,
    issue: 1,
    version: "test",
    models: {},
    baseSha: "sha",
    branch: "b",
    state: "direct",
    counters: { ...INITIAL_COUNTERS },
    steps: [],
    ...over,
  };
}

const empty = next(run(), { kind: "fell-through" });
assert(
  empty.state === "handback",
  `direct fell-through → handback, the direct-empty reason (got ${empty.state})`,
);
assert(empty.state !== "specify", "direct fell-through never reaches specify");

process.exit(exit);
