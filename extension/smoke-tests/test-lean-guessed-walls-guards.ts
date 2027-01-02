#!/usr/bin/env bun
/**
 * lean #2759 fix round — what still bounds work once the guessed walls are gone.
 *
 *   (H1a) the direct gate is clamped to the host deadline: a gate on a near deadline is cut to
 *         `unknown` with the deadline named, and the head still ships;
 *   (H1c) is `test-lean-guessed-walls-review-room.ts`;
 *   (H1d) the gate's reserve is derived: the review reserve plus half the room above the review's line;
 *   (M1)  a bound at or past 2^31 ms arms no timer (node would fire it at about 1 ms);
 *   (M2)  a malformed bound knob still means no bound, but is warned about;
 *   (M3)  an empty silence-detector knob is unset (the detector's default), never 0 (off);
 *   (L2)  a lens ended at a bound nobody set by knob does not name that knob.
 */
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { directGateReserveMs, directGateWallMs } from "../src/lean-direct-gate-wall.ts";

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

import { ON_NOW, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { PROJECT_SUITE, SOURCE_WRITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    failed = 1;
  }
}
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(path.join(tmpdir(), "lean-walls-guards-"));

// ── (H1a) the direct gate on a near deadline: cut, and the head still SHIPS ────────
// The run's clock is real time from the fixture's epoch, plus an offset the suite itself bumps 16
// minutes once it has run 8 s. A gate that may run to deadline − allowance (the line where the engine
// starts nothing) lives through the bump and leaves publish no room; a gate clamped to keep the review
// reserve is cut first, and publish pushes the delivered head.
{
  const allowance = 2_000;
  const reserve = 15 * 60_000;
  const offsetFile = path.join(tmp, "clock-offset");
  const offset = (): number =>
    existsSync(offsetFile) ? Number(readFileSync(offsetFile, "utf8").trim()) || 0 : 0;
  const started = Date.now();
  const ran = await withEnv(
    {
      PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
      PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
      // This row measures the head gate's wall, not the independent base pre-check.
      PI_ENSEMBLE_DEVELOP_BASELINE_PROBE: "0",
      PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: undefined,
      PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: String(allowance),
      // Room for the step, the review reserve, and a few seconds of gate.
      PI_ENSEMBLE_CYCLE_DEADLINE: String(ON_NOW + allowance + reserve + 6_000),
    },
    () =>
      runDirectCase({
        turns: [{ writes: SOURCE_WRITE }],
        directFirst: true,
        telemetryGate: {
          verify: {
            ...PROJECT_SUITE,
            fast: `sleep 8; echo 960000 > ${offsetFile}; sleep 30; ./run-all.sh`,
          },
          testDir: "tests",
        },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
        now: () => ON_NOW + (Date.now() - started) + offset(),
      }),
  );
  const ms = Date.now() - started;
  const steps = ran.result.run.steps;
  const oc = steps.find((s) => s.state === "direct")?.outcome;
  assert(oc?.kind === "delivered", `(H1a) the direct step delivered (got ${String(oc?.kind)})`);
  assert(
    oc?.directVerify?.verdict === "unknown" && /deadline/.test(String(oc?.directVerify?.reason)),
    `(H1a) the gate cut by the deadline is unknown, naming the deadline (got ${JSON.stringify(oc?.directVerify)})`,
  );
  assert(ms < 30_000, `(H1a) the gate was cut, not run through the suite (${ms} ms)`);
  const publish = steps.find((s) => s.state === "publish");
  assert(
    publish?.outcome !== undefined && publish.outcome.kind !== "error",
    `(H1a) publish ran after the gate (got ${JSON.stringify(publish?.outcome ?? ran.result.run.result?.reason ?? null).slice(0, 300)})`,
  );
  const delivered = oc?.kind === "delivered" ? (oc.directHead ?? "") : "";
  const remote = (() => {
    try {
      return git(ran.repoRoot, "ls-remote", "origin");
    } catch {
      return "";
    }
  })();
  assert(
    delivered !== "" && remote.includes(delivered),
    `(H1a) origin carries the delivered head ${delivered.slice(0, 12)}`,
  );
}

// ── (H1d) the direct gate's reserve, derived from the deadline and the review reserve alone ──
await withEnv({ PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "2000" }, async () => {
  const reserve = 15 * 60_000;
  const line = 2_000 + reserve;
  assert(directGateReserveMs(undefined, 0) === reserve, "(H1d) no deadline: the review reserve");
  assert(
    directGateReserveMs(line + 40 * 60_000, 0) === reserve + 20 * 60_000,
    "(H1d) 40 min above the review's line: the gate keeps the review 20 of them",
  );
  assert(
    directGateReserveMs(line - 1, 0) === reserve,
    "(H1d) already inside the review's line: the review reserve, never less",
  );
  assert(
    directGateReserveMs(line, 0) === reserve,
    "(H1d) exactly on the review's line: the reserve",
  );
  assert(
    directGateReserveMs(line + 1, 0) === reserve,
    "(H1d) 1 ms above the line (odd): the half floors to 0, the gate gets the odd ms",
  );
  assert(
    directGateReserveMs(line + 3, 0) === reserve + 1,
    "(H1d) 3 ms above the line: the review keeps 1, the gate gets 2 (the floor favours the gate by at most 1 ms)",
  );
  assert(
    directGateReserveMs(line + 40 * 60_000, 10 * 60_000) === reserve + 15 * 60_000,
    "(H1d) the room is read from the gate's own start, not the epoch",
  );
});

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
      cwd: tmp,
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

rmSync(tmp, { recursive: true, force: true });
cleanupRoots();
process.exit(failed);
