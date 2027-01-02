#!/usr/bin/env bun
/** Deadline bounds for project verify commands, including the handback they must leave. */
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runLean } from "../src/lean/engine.ts";
import type { LeanHandlers } from "../src/lean/engine.ts";
import { handoffAllowanceMs } from "../src/lean/deadline.ts";
import { handoffReportBoundMs } from "../src/lean/engine-report.ts";
import { loadRun } from "../src/lean/state.ts";
import { projectIssuesFromRecords } from "../src/headless/lean-crash-projection.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import { runTier } from "../src/lean/verify-steps.ts";
import {
  VERIFY_DEADLINE_BOUND_REASON,
  isVerifyDeadlineBoundError,
  verifyDeadlineBoundMs,
  verifyDeadlineExec,
  verifyDeadlineRemainingMs,
} from "../src/verify-deadline-bound.ts";
import { verifyDeadlineGate, withVerifyDeadlineGate } from "../src/verify-deadline-gate.ts";
import { gateClock } from "../src/lean-direct-gate-wall.ts";
import { withEnv } from "./lib/env-scope.ts";
import { tempDir } from "./lib/lean-engine-fixtures.ts";

const START = 1_700_000_000_000;
const DEADLINE = START + 4_200_000;
const ENV = {
  PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "480000",
  PI_ENSEMBLE_DISPATCH_CAPS: "1",
  PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND: "1",
};

await withEnv(ENV, async () => {
  let now = DEADLINE - 600_000;
  const ctx = { deadlineMs: DEADLINE, now: () => now };
  const first = verifyDeadlineBoundMs(ctx, 2_000_000, "verify fast");
  assert.equal(first.timeoutMs, 600_000 - handoffAllowanceMs());
  assert.equal(first.clamped, true);
  now += 1_000;
  const second = verifyDeadlineBoundMs(ctx, 2_000_000, "verify fast");
  assert.ok(second.timeoutMs < first.timeoutMs, "each spawn re-reads the remaining room");

  now = DEADLINE - handoffAllowanceMs() + 1;
  let late: unknown;
  try {
    verifyDeadlineBoundMs(ctx, 2_000_000, "verify fast");
  } catch (err) {
    late = err;
  }
  assert.ok(late instanceof Error);
  assert.match(late.message, /cycle deadline/);
  assert.match(late.message, /not started/);
  assert.throws(
    () =>
      verifyDeadlineRemainingMs(
        { deadlineMs: DEADLINE, now: () => DEADLINE - handoffAllowanceMs() },
        2_000_000,
      ),
    /verify deadline bound/,
  );

  const noDeadline = verifyDeadlineBoundMs(
    { deadlineMs: undefined, now: () => now },
    2_000_000,
    "verify fast",
  );
  assert.equal(noDeadline.timeoutMs, 2_000_000);
  assert.equal(noDeadline.inert, "deadline");
});

await withEnv({ ...ENV, PI_ENSEMBLE_DISPATCH_CAPS: "0" }, async () => {
  const inert = verifyDeadlineBoundMs(
    { deadlineMs: DEADLINE, now: () => DEADLINE - 600_000 },
    2_000_000,
    "verify fast",
  );
  assert.equal(inert.timeoutMs, 2_000_000);
  assert.equal(inert.inert, "caps");
});

for (const value of ["0", "00", "0 ", "false", ""] as const) {
  await withEnv({ ...ENV, PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND: value }, async () => {
    const arm = verifyDeadlineBoundMs(
      { deadlineMs: DEADLINE, now: () => DEADLINE - 600_000 },
      2_000_000,
      "verify fast",
    );
    assert.equal(arm.inert === "switch", value === "0");
    if (value !== "0") assert.equal(arm.timeoutMs, 600_000 - handoffAllowanceMs());
  });
}

await withEnv(ENV, async () => {
  let now = DEADLINE - 600_000;
  const calls: { cmd: string; opts: Record<string, unknown> }[] = [];
  const exec = ((cmd: string, opts: Record<string, unknown> = {}) => {
    calls.push({ cmd, opts });
    return Promise.resolve({ stdout: "" });
  }) as VerifyExec;
  const bounded = verifyDeadlineExec({ deadlineMs: DEADLINE, now: () => now }, exec);
  const project = {
    cwd: "/tmp",
    timeout: 2_000_000,
    killGroup: true,
    maxBuffer: 16,
  };
  await bounded.exec("true", project);
  assert.equal(calls[0]?.opts.timeout, 600_000 - handoffAllowanceMs());
  const git = { cwd: "/tmp", argv: ["status"], timeout: 2_000_000 };
  await bounded.exec("git", git);
  assert.equal(calls[1]?.opts, git, "short git commands keep their own options");
  const projectGit = {
    cwd: "/tmp",
    argv: ["-c", "alias.slow=!sleep slow 20"],
    timeout: 2_000_000,
    killGroup: true,
  };
  await bounded.exec("git", projectGit);
  assert.equal(calls.at(-1)?.opts.timeout, 600_000 - handoffAllowanceMs());
  assert.deepEqual(calls.at(-1)?.opts.argv, projectGit.argv);
  now += 1_000;
  await bounded.exec("true", project);
  assert.ok(Number(calls.at(-1)?.opts.timeout) < Number(calls[0]?.opts.timeout));
  const roster = { cwd: "/tmp", argv: ["slow-roster.sh"], timeout: 2_000_000, killGroup: true };
  await bounded.exec("bash", roster);
  assert.equal(calls.at(-1)?.opts.timeout, 600_000 - handoffAllowanceMs() - 1_000);
  assert.deepEqual(calls.at(-1)?.opts.argv, roster.argv);
  const zero = { cwd: "/tmp", timeout: 0, killGroup: true };
  await bounded.exec("true", zero);
  assert.equal(calls.at(-1)?.opts.timeout, 600_000 - handoffAllowanceMs() - 1_000);
  assert.ok(Number(calls.at(-1)?.opts.timeout) > 0, "a zero timeout still receives a positive clamp");

  now = DEADLINE - handoffAllowanceMs() + 1;
  const beforeLate = calls.length;
  let late: unknown;
  try {
    await bounded.exec("true", project);
  } catch (err) {
    late = err;
  }
  assert.ok(late instanceof Error);
  assert.match(late.message, /not started/);
  assert.equal(calls.length, beforeLate, "a late start never spawns");

  await withEnv({ ...ENV, PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND: "0" }, async () => {
    const off = verifyDeadlineExec({ deadlineMs: DEADLINE, now: () => now }, exec);
    const original = { ...project };
    await off.exec("true", original);
    assert.equal(calls.at(-1)?.opts, original, "switch-off forwards the original options object");
  });
  await withEnv(ENV, async () => {
    const inert = verifyDeadlineExec({ deadlineMs: undefined, now: () => now }, exec);
    const original = { ...project };
    await inert.exec("true", original);
    assert.equal(calls.at(-1)?.opts, original, "no deadline preserves the original options");
  });
  await withEnv({ ...ENV, PI_ENSEMBLE_DISPATCH_CAPS: "0" }, async () => {
    const inert = verifyDeadlineExec({ deadlineMs: DEADLINE, now: () => now }, exec);
    const original = { ...project };
    await inert.exec("true", original);
    assert.equal(calls.at(-1)?.opts, original, "caps-off preserves the original options");
  });
  now = DEADLINE - 600_000;
  const external = verifyDeadlineExec(
    { deadlineMs: DEADLINE, now: () => now },
    (async () => {
      throw { signal: "SIGKILL", code: null };
    }) as VerifyExec,
  );
  let externalError: unknown;
  try {
    await external.exec("true", project);
  } catch (err) {
    externalError = err;
  }
  assert.equal(isVerifyDeadlineBoundError(externalError), false);
});

// An existing timeout that already equals the cycle bound is still a named bound kill. An external
// SIGKILL is not: it did not come from the executor's timeout.
{
  const start = DEADLINE - 600_000;
  const ctx = { deadlineMs: DEADLINE, now: () => start };
  const project = { cwd: "/tmp", timeout: 120_000, killGroup: true };
  const equal = verifyDeadlineExec(ctx, (async () => {
    throw { killed: true, code: null };
  }) as VerifyExec);
  let equalError: unknown;
  try {
    await equal.exec("true", project);
  } catch (err) {
    equalError = err;
  }
  assert.equal(isVerifyDeadlineBoundError(equalError), true);
  assert.throws(() => equal.throwIfBounded(), /verify deadline bound/);

  const external = verifyDeadlineExec(ctx, (async () => {
    throw { killed: false, signal: "SIGKILL", code: null };
  }) as VerifyExec);
  let externalError: unknown;
  try {
    await external.exec("true", project);
  } catch (err) {
    externalError = err;
  }
  assert.equal(isVerifyDeadlineBoundError(externalError), false);
  assert.doesNotThrow(() => external.throwIfBounded());

  const overflow = verifyDeadlineExec(ctx, (async () => {
    throw { killed: true, timedOutKill: false, overflow: "stdout", code: null };
  }) as VerifyExec);
  let overflowError: unknown;
  try {
    await overflow.exec("true", project);
  } catch (err) {
    overflowError = err;
  }
  assert.equal(isVerifyDeadlineBoundError(overflowError), false);
  assert.doesNotThrow(() => overflow.throwIfBounded());
}

// The direct gate's older reserve remains the tighter bound when it is tighter than the cycle
// bound. Its kill stays a gate refusal, not a new cycle-timeout handback.
{
  const now = DEADLINE - 900_000;
  const ctx = { run: { deadlineMs: DEADLINE }, now: () => now, reserveMs: 300_000 };
  const exec = (async () => {
    throw { killed: true, timedOutKill: true, code: null };
  }) as VerifyExec;
  const gate = verifyDeadlineGate(ctx, exec);
  const clock = gateClock(DEADLINE, ctx.now, ctx.reserveMs);
  const read = gate.read(clock, 2_000_000);
  assert.equal(read.bounded(), 120_000);
  let error: unknown;
  try {
    await read.exec("true", { cwd: "/tmp", timeout: read.bounded(), killGroup: true });
  } catch (err) {
    error = err;
  }
  assert.equal(isVerifyDeadlineBoundError(error), false);
  assert.doesNotThrow(() => gate.throwIfBounded());
}

// A zero reading caused by the cycle itself is the named late-start error, not a wall refusal.
{
  const exec = (async () => ({ stdout: "" })) as VerifyExec;
  await withEnv({ ...ENV, PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: "0" }, async () => {
    const ctx = {
      run: { deadlineMs: DEADLINE },
      now: () => DEADLINE - handoffAllowanceMs(),
      reserveMs: 0,
    };
    const gate = verifyDeadlineGate(ctx, exec);
    const read = gate.read(gateClock(DEADLINE, ctx.now, 0), 2_000_000);
    assert.throws(() => read.left(), /verify deadline bound/);
    assert.throws(() => read.bounded(), /verify deadline bound/);
  });
}

// A wall or reserve cut with cycle room left remains an ordinary gate refusal.
{
  const exec = (async () => ({ stdout: "" })) as VerifyExec;
  await withEnv({ ...ENV, PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: "0" }, async () => {
    const ctx = {
      run: { deadlineMs: DEADLINE },
      now: () => DEADLINE - handoffAllowanceMs() - 1_000,
      reserveMs: 2_000,
    };
    const gate = verifyDeadlineGate(ctx, exec);
    const read = gate.read(gateClock(DEADLINE, ctx.now, ctx.reserveMs), 2_000_000);
    assert.equal(read.left(), 0);
    assert.equal(read.bounded(), 1);
  });
}

// Inert arms preserve the old call and say why the lever did not fire.
{
  const original = process.stderr.write;
  let disclosed = "";
  process.stderr.write = ((chunk: string | Uint8Array) => {
    disclosed += String(chunk);
    return true;
  }) as typeof process.stderr.write;
  try {
    const exec = (async () => ({ stdout: "" })) as VerifyExec;
    await withEnv(ENV, async () => {
      const noDeadline = verifyDeadlineExec({ deadlineMs: undefined, now: () => START }, exec);
      await noDeadline.exec("true", { cwd: "/tmp", timeout: 2_000_000, killGroup: true });
    });
    await withEnv({ ...ENV, PI_ENSEMBLE_DISPATCH_CAPS: "0" }, async () => {
      const capsOff = verifyDeadlineExec(
        { deadlineMs: DEADLINE, now: () => START },
        exec,
      );
      await capsOff.exec("true", { cwd: "/tmp", timeout: 2_000_000, killGroup: true });
    });
    assert.match(disclosed, /inert: no cycle deadline/);
    assert.match(disclosed, /inert: PI_ENSEMBLE_DISPATCH_CAPS=0/);
  } finally {
    process.stderr.write = original;
  }
}

// The panel row: a 4200 s cell, a 2000 s verify starting 600 s before the deadline.
// The fake executor advances the injected clock by the bound it received and then kills.
{
  const { dir, cleanup } = tempDir();
  try {
    await withEnv({ ...ENV, PI_ENSEMBLE_CYCLE_DEADLINE: String(DEADLINE) }, async () => {
      let now = DEADLINE - 600_000;
      const kept = path.join(dir, "kept-by-the-verify.txt");
      const calls: { timeout?: number }[] = [];
      const exec = ((cmd: string, opts: Record<string, unknown> = {}) => {
        calls.push({ timeout: opts.timeout as number | undefined });
        now += Number(opts.timeout);
        writeFileSync(kept, "the work remains for handback\n");
        return Promise.reject({
          killed: true,
          timedOutKill: true,
          code: null,
        });
      }) as VerifyExec;
      const handlers: LeanHandlers = {
        ready: async () => ({ kind: "ok" }),
        direct: async (ctx) => {
          const gate = withVerifyDeadlineGate(async (_ctx, deps) => {
            await runTier("fast", "true", dir, deps.deadlineGate.exec, 2_000_000);
            return { kind: "delivered" } as const;
          });
          return await gate(
            { run: { deadlineMs: ctx.run.deadlineMs }, now: ctx.now, reserveMs: 0 },
            { exec },
          );
        },
        handback: async () => ({ kind: "done", posted: true }),
      };
      const result = await runLean({
        repoRoot: dir,
        issue: 2648,
        handlers,
        now: () => now,
        seed: {
          version: "test",
          baseSha: "0".repeat(40),
          branch: "lean/issue-2648",
        },
      });
      const direct = result.run.steps.find((step) => step.state === "direct");
      assert.equal(direct?.outcome?.kind, "error");
      assert.match(String(direct?.outcome?.message), new RegExp(VERIFY_DEADLINE_BOUND_REASON));
      assert.match(String(direct?.outcome?.message), /timed out/);
      assert.equal(calls[0]?.timeout, 600_000 - handoffAllowanceMs());
      assert.equal(result.state, "handed-back");
      const persisted = loadRun(dir, 2648);
      const handback = persisted?.steps.find((step) => step.state === "handback");
      assert.ok(handback?.endedAt !== undefined);
      assert.ok(handback.endedAt <= DEADLINE + handoffAllowanceMs());
      assert.ok(handback.endedAt - handback.startedAt <= handoffReportBoundMs());
      const [projection] = await projectIssuesFromRecords(dir, [2648]);
      assert.match(projection?.failure?.message ?? "", /verify deadline bound/);
      assert.equal(existsSync(kept), true, "the killed verify's work remains for handback");
    });
  } finally {
    cleanup();
  }
}

// A named error from review takes the same bounded handback, not the ordinary review fallback.
{
  const { dir, cleanup } = tempDir();
  try {
    await withEnv(ENV, async () => {
      const message = `${VERIFY_DEADLINE_BOUND_REASON}: verify command timed out`;
      const result = await runLean({
        repoRoot: dir,
        issue: 2649,
        handlers: {
          ready: async () => ({ kind: "ok" }),
          direct: async () => ({ kind: "delivered" }),
          publish: async () => ({
            kind: "ok",
            prUrl: "https://forge.invalid/o/r/pull/1",
          }),
          review: async () => {
            throw new Error(message);
          },
          handback: async () => ({ kind: "done", posted: true }),
        },
        now: () => START,
        seed: {
          version: "test",
          baseSha: "0".repeat(40),
          branch: "lean/issue-2649",
        },
      });
      const review = result.run.steps.find((step) => step.state === "review");
      assert.equal(review?.outcome?.kind, "error");
      assert.equal(review?.outcome?.message, message);
      assert.equal(result.state, "handed-back");
      assert.ok(result.run.steps.some((step) => step.state === "handback"));
    });
  } finally {
    cleanup();
  }
}

console.log("✓ test-lean-verify-deadline-bound");
