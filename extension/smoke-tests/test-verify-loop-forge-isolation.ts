#!/usr/bin/env bun
/**
 * Issue #2787 — the forge-isolation canary, gate half: a real forge call is refused, and
 * each lever of the gate is shown to be the thing doing the refusing.
 *
 * `lib/verify-forge-isolation.sh` puts a refusing `gh`/`glab` in front of PATH for every
 * test child, exports an empty `GH_CONFIG_DIR`/`GLAB_CONFIG_DIR`, unsets the forge token
 * names, and counts the calls the shims refused. This file proves that gate catches a real
 * call, in the only way a gate can be proven: by watching it fire, and then by deleting one
 * lever at a time and watching the same fixture pass.
 *
 * The fixtures are written into a TEMP dir (never into smoke-tests/, so a fixture that calls
 * the real `gh` is never a file a later glob collects): a child that calls `gh api user`
 * through child_process (the shape that posted handoff comments on public issues of this
 * repository), and one that only probes `gh --version` (the probe a dozen offline tests make,
 * which must keep working). The mutants, each deleted in its own copy: the replay's
 * violation check (M1) and the isolation half's config/token/PATH block (built here and
 * consumed again by the credential half's M3).
 *
 * Each mutant stays safe only because of the environment the harness builds around every run
 * (`baseEnv`): a scrubbed environment with no credential of any kind, and a second,
 * independent refusing `gh` on PATH behind the loop's shim — whatever a mutant removes, that
 * last shim answers and never forwards, so nothing leaves the host. The scrub is a whitelist
 * on purpose: a deny-list of token names would leak the next credential a CI image starts
 * exporting, and a whitelist leaks whatever the host adds — the harness shim covers the
 * residual. `PATH` is the one pass-through, and only so the harness shim can be injected first.
 *
 * One of five canary files; the case bodies are shared with its siblings in
 * the `lib/forge-isolation-*-cases.ts` modules.
 */

import { createCanary } from "./lib/forge-isolation-canary-exit.ts";
import { coreGateCases } from "./lib/forge-isolation-core-cases.ts";
import { setCanaryTag } from "./lib/forge-isolation-harness.ts";

const canary = createCanary();
setCanaryTag("gate");

await coreGateCases(canary.assert);

canary.finish();
