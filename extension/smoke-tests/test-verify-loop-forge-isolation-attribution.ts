#!/usr/bin/env bun
/**
 * Issue #2787 — the forge-isolation canary, attribution half: which job a violation record belongs to.
 *
 * The CI shape this closes: four shards, each failing on its FIRST test with a byte count that
 * test never produced, because the whole shard's violations sat in one shared log and the
 * replay charged them to whichever slot drained first. These cases run two jobs through the
 * shipped pool with the offender blocked after its own call, read the per-job records
 * afterwards, and drive the shared-log and degraded-gate mutants — a gate never observed
 * failing proves nothing (AGENTS.md §6), so the innocent bystander must be charged under the
 * mutant and clean under the shipped gate.
 *
 * They also pin the placement the whole suite actually uses (records inside the loop's own
 * per-run directory, named on argv and never read from the environment), the gate's own
 * self-check leaving bytes in nobody's log, the token strip asserted by name rather than by
 * shape, and that a degraded gate cannot let the run exit 0.
 *
 * One of five canary files; the case bodies are shared with its siblings in
 * the `lib/forge-isolation-*-cases.ts` modules.
 */

import {
  attributionDegradedCases,
  attributionPairCases,
  attributionPlacementCases,
} from "./lib/forge-isolation-attribution-cases.ts";
import { createCanary } from "./lib/forge-isolation-canary-exit.ts";
import { setCanaryTag } from "./lib/forge-isolation-harness.ts";

const canary = createCanary();
setCanaryTag("attribution");

await attributionPairCases(canary.assert);
await attributionPlacementCases(canary.assert);
await attributionDegradedCases(canary.assert);

canary.finish();
