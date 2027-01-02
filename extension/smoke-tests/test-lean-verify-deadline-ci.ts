#!/usr/bin/env bun
/** CI's base probe uses the same per-spawn deadline bound and named error. */
import assert from "node:assert/strict";
import { mock } from "bun:test";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import { withEnv } from "./lib/env-scope.ts";

const real = await import("../src/lean/ci-excuse.ts");
let seenTimeout: unknown;
mock.module(new URL("../src/lean/ci-excuse.ts", import.meta.url).href, () => ({
  ...real,
  fullTierExcuse: async (opts: {
    timeoutMs: number;
    deps: { exec: VerifyExec };
  }) => {
    await opts.deps.exec("sleep", {
      cwd: "/tmp",
      timeout: opts.timeoutMs,
      killGroup: true,
    });
    return { kind: "refused" as const, why: "unreachable" };
  },
}));
const { fullTierExcuseBounded } = await import("../src/verify-ci-deadline.ts");
const { cleanUp, run } = await import("./lib/lean-ci-recorder.ts");

const start = 1_700_000_000_000;
const deadline = start + 600_000;
await withEnv(
  {
    PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "480000",
    PI_ENSEMBLE_DISPATCH_CAPS: "1",
    PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND: "1",
  },
  async () => {
    const exec = ((cmd: string, opts: Record<string, unknown> = {}) => {
      seenTimeout = opts.timeout;
      return Promise.reject({ killed: true, timedOutKill: true, code: null });
    }) as VerifyExec;
    let thrown: unknown;
    try {
      await fullTierExcuseBounded({
        deps: { exec } as never,
        ctx: {
          run: { deadlineMs: deadline, baseSha: "0".repeat(40) },
          now: () => start,
        } as never,
        full: "sleep",
        wt: "/tmp",
        stream: "",
        ran: undefined,
        timeoutMs: 2_000_000,
      });
    } catch (err) {
      thrown = err;
    }
    assert.ok(thrown instanceof Error);
    assert.match(thrown.message, /verify deadline bound/);
    assert.match(thrown.message, /timed out/);
    assert.equal(seenTimeout, 120_000);
  },
);
// The CI HEAD tier, not only its base probe, gets the named bound outcome.
await withEnv(
  {
    PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "480000",
    PI_ENSEMBLE_DISPATCH_CAPS: "1",
    PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND: "1",
  },
  async () => {
    const ran = await run({
      full: "true",
      clockMs: start,
      deadlineMs: start + 600_000,
      tierTimeoutMs: 2_000_000,
      tierFails: { killed: true, timedOutKill: true, code: null },
    });
    assert.equal(ran.tierTimeoutMs, 120_000);
    assert.equal(ran.outcome, undefined);
    assert.match(String(ran.threw?.message), /verify deadline bound/);
    assert.match(String(ran.threw?.message), /timed out/);
  },
);
cleanUp();
console.log("✓ test-lean-verify-deadline-ci");
