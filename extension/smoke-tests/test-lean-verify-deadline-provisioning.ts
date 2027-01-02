#!/usr/bin/env bun
/** A deadline error swallowed by base provisioning stays marked for the handback. */
import assert from "node:assert/strict";
import { mock } from "bun:test";
import { handoffAllowanceMs } from "../src/lean/deadline.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import { isVerifyDeadlineBoundError } from "../src/verify-deadline-bound.ts";
import { withEnv } from "./lib/env-scope.ts";

const start = 1_700_000_000_000;
const deadline = start + 600_000;
let now = start;
const real = await import("../src/lean/verify-baseline.ts");
mock.module(new URL("../src/lean/verify-baseline.ts", import.meta.url).href, () => ({
  ...real,
  probeTierAtBase: async (opts: { remainingMs?: () => number }) => {
    // The provisioner catches this callback error and returns an ordinary hook failure.
    now = deadline - handoffAllowanceMs() + 1;
    try {
      opts.remainingMs?.();
    } catch {}
    return { status: "unusable", infrastructure: true, reason: "provisioning failed" };
  },
}));
const { fullTierExcuse } = await import("../src/lean/ci-excuse.ts");

await withEnv(
  {
    PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "480000",
    PI_ENSEMBLE_DISPATCH_CAPS: "1",
    PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND: "1",
  },
  async () => {
    let thrown: unknown;
    try {
      await fullTierExcuse({
        deps: { exec: (async () => ({ stdout: "" })) as VerifyExec } as never,
        ctx: {
          repoRoot: "/tmp",
          issue: 2648,
          run: { deadlineMs: deadline, baseSha: "0".repeat(40) },
          now: () => now,
        } as never,
        full: "true",
        wt: "/tmp",
        stream: "boom",
        ran: { stdout: "boom", code: 1 },
        timeoutMs: 2_000_000,
      });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof Error);
    assert.equal(isVerifyDeadlineBoundError(thrown), true);
    assert.match(thrown.message, /verify deadline bound/);
  },
);

console.log("✓ test-lean-verify-deadline-provisioning");
