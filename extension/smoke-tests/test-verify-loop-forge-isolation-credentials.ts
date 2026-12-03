#!/usr/bin/env bun
/**
 * Issue #2787 — the forge-isolation canary, credential half: what reaches a test child.
 *
 * The gate claims that no token, key or secret survives to a test child, that a test's own
 * fake `gh` still wins PATH (the supported way to exercise forge code, which the loop's
 * prefix must not break), and that an availability probe keeps being answered by the real CLI.
 * These cases judge those claims directly, and M3 deletes the isolation half's credential
 * block to show the strip — not the fixture's own silence — is what makes them green.
 *
 * The credential names the probe watches are read from the gate itself (see `watchlist`): the
 * probe used to carry its own list, which proved only that eight names this file had chosen
 * did not leak, not that the gate's do. The assertion that the list is non-empty travels with
 * the probe, so this file judges its own vacuity rather than inheriting another's.
 *
 * One of five canary files; the case bodies are shared with its siblings in
 * the `lib/forge-isolation-*-cases.ts` modules.
 */

import { createCanary } from "./lib/forge-isolation-canary-exit.ts";
import { coreCredentialCases } from "./lib/forge-isolation-core-cases.ts";
import { setCanaryTag } from "./lib/forge-isolation-harness.ts";

const canary = createCanary();
setCanaryTag("credentials");

await coreCredentialCases(canary.assert);

canary.finish();
