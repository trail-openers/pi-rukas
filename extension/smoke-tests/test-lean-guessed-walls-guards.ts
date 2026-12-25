#!/usr/bin/env bun
/**
 * Bounds and knobs that guard against silent or runaway waits, as the lean fix round left them (#2759).
 *
 *   (M1)  a bound at or past 2^31 ms arms no timer (node would fire it at about 1 ms);
 *   (M2)  a malformed bound knob still means no bound, but is warned about;
 *   (M3)  an empty silence-detector knob is unset (the detector's default), never 0 (off);
 *   (L2)  a lens ended at a bound nobody set by knob does not name that knob.
 */
import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { PassThrough } from "node:stream";
import { directGateWallMs } from "../src/lean-direct-gate-wall.ts";
import { failedLensRow } from "../src/lens-review-child-failure.ts";
import { armChildBound, lensChildBoundMs } from "../src/spawn-child-bound.ts";
import { createWallClockBackstop } from "../src/spawn-supervision.ts";
import {
  inactivityTimeoutMs,
  spawnBackstopMs,
  toolInactivityTimeoutMs,
} from "../src/spawn-support.ts";
import type { DispatchResult } from "../src/types.ts";
import { withEnv } from "./lib/env-scope.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    failed = 1;
  }
}
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── (M1) a bound past setTimeout's range arms no timer ──────────────────────
{
  const huge = 2 ** 31;
  let fired = false;
  const stop = createWallClockBackstop({
    child: {} as ChildProcess,
    timeoutMs: huge,
    onTimeout: () => {
      fired = true;
      return true;
    },
  });
  let steered = false;
  let killed = false;
  const bound = await withEnv({ PI_ENSEMBLE_DISPATCH_CAPS: undefined }, async () =>
    armChildBound({
      child: { exitCode: null, signalCode: null } as unknown as ChildProcess,
      boundMs: huge,
      cwd: process.cwd(),
      onSteer: () => {
        steered = true;
      },
      stdin: new PassThrough(),
      reported: () => false,
      childExited: () => false,
      preempted: () => false,
      commits: false,
      graceMs: 0,
      onKill: () => {
        killed = true;
      },
    }),
  );
  await tick(40);
  stop();
  bound.stop();
  assert(!fired, "(M1) a 2^31 ms backstop does not fire at once");
  assert(!steered && !killed, "(M1) a 2^31 ms child bound neither steers nor kills at once");
}

// ── (M2) malformed knobs warn, and still mean no bound ──────────────────────
async function warned(
  env: Record<string, string>,
  read: () => unknown,
): Promise<[unknown, string]> {
  const write = process.stderr.write.bind(process.stderr);
  let out = "";
  process.stderr.write = ((s: string) => {
    out += s;
    return true;
  }) as typeof process.stderr.write;
  try {
    const v = await withEnv(env, async () => read());
    return [v, out];
  } finally {
    process.stderr.write = write;
  }
}
for (const [name, read] of [
  ["PI_ENSEMBLE_LENS_BOUND_MS", lensChildBoundMs],
  ["PI_ENSEMBLE_SPAWN_TIMEOUT_MS", spawnBackstopMs],
  ["PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS", directGateWallMs],
] as const) {
  const [v, out] = await warned({ [name]: "30m" }, read);
  assert(v === undefined && out.includes(name), `(M2) ${name}="30m" is no bound, with a warning`);
  const [ok, quiet] = await warned({ [name]: " 5000 " }, read);
  assert(ok === 5000 && quiet === "", `(M2) ${name}=" 5000 " reads 5000 (trimmed), silently`);
}

// ── (M3) an empty silence knob keeps the detector ──────────────────────────
await withEnv(
  { PI_ENSEMBLE_INACTIVITY_TIMEOUT_MS: "", PI_ENSEMBLE_TOOL_INACTIVITY_TIMEOUT_MS: " " },
  async () => {
    assert(
      inactivityTimeoutMs() === 30 * 60_000,
      "(M3) an empty model-silence knob is the default",
    );
    assert(
      toolInactivityTimeoutMs() === 60 * 60_000,
      "(M3) an empty tool-silence knob is the default",
    );
  },
);
await withEnv({ PI_ENSEMBLE_INACTIVITY_TIMEOUT_MS: "0" }, async () => {
  assert(inactivityTimeoutMs() === 0, "(M3) an explicit 0 still turns the watch off");
});

// ── (L2) the lens failure text names only a knob that was set ───────────────
await withEnv({ PI_ENSEMBLE_LENS_BOUND_MS: undefined }, async () => {
  const row = failedLensRow({
    lens: "SECURITY",
    result: { ok: false, ms: 50 * 60_000, killCause: "child-bound" } as DispatchResult,
    attempts: 1,
    findings: [],
    startMs: 0,
    boundMs: 50 * 60_000,
  });
  assert(
    !String(row.parseError).includes("PI_ENSEMBLE_LENS_BOUND_MS") &&
      /bound/.test(String(row.parseError)),
    `(L2) an unset knob is not named as the bound that ended the lens (${row.parseError})`,
  );
});

process.exit(failed);
