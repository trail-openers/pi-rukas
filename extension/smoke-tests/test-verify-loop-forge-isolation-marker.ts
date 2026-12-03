#!/usr/bin/env bun
/**
 * Issue #2787 — the forge-isolation canary, marker half: the guard a CLI-spawning test runs behind.
 *
 * `test-headless-supervised-child.ts` spawns the real headless CLI, and a direct run of it
 * posted handoff comments on public issues of this repository. It now refuses to run unless
 * the verify loop exported `VERIFY_LOOP_FORGE_ISOLATED=1`, which
 * `lib/verify-forge-isolation.sh` does only after its shim self-checks pass. A refusal nobody
 * has seen is a claim, so this file runs the guard from both sides: the shipped loop must let
 * a guarded CLI-spawner through, and a copy of the isolation half with the marker export
 * deleted must stop it, naming the test and the missing marker.
 *
 * The mutant deletes ONE line and nothing else, so the shims in that copy stay intact and
 * still refuse: a stop under it is attributable to the marker and could not be a
 * broken-shim artefact.
 *
 * One of five canary files; the case bodies are shared with its siblings in
 * the `lib/forge-isolation-*-cases.ts` modules.
 */

import { createCanary } from "./lib/forge-isolation-canary-exit.ts";
import { coreMarkerCases } from "./lib/forge-isolation-core-cases.ts";
import { setCanaryTag } from "./lib/forge-isolation-harness.ts";

const canary = createCanary();
setCanaryTag("marker");

await coreMarkerCases(canary.assert);

canary.finish();
