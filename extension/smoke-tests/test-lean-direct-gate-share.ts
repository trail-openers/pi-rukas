#!/usr/bin/env bun
/**
 * lean direct gate: the `command` criteria leg runs on the gate's clock (#2760).
 *
 *   (S1) a `command` criterion that would outlive the gate's share is cut, and the leg records a
 *        refusal naming the deadline and why the criterion did not run;
 *   (S3) the per-criterion split keeps the single-call timeouts: each run gets at most the 120 s test
 *        timeout (or less, by the gate's clock), and ONE 600 s budget spans the whole leg.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { commandsOnClock } from "../src/lean-direct-command.ts";
import { directGateReserveMs } from "../src/lean-direct-gate-wall.ts";
import { loadWorkConfig } from "../src/lean/config.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { TEST_TIMEOUT_MS } from "../src/lean/specify-proof.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { ON_NOW, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { PROJECT_SUITE, SOURCE_WRITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { SPEC } from "./lib/lean-seed-fixtures.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    failed = 1;
  }
}
const tmp = mkdtempSync(path.join(tmpdir(), "lean-gate-share-"));

/** The handoff allowance the S1 row runs under, in ms. */
const SHARE_ALLOWANCE_MS = 2_000;

/**
 * A delivered direct head whose gate is slow and near the deadline. The run's clock is real time,
 * anchored at the engine's first reading (after the fixture repo exists), so host load during setup
 * cannot eat the room the row gives. `room` is how long the gate may run past its share, in ms.
 */
async function slowGateRun(o: { verify: Record<string, string>; room: number; body: string }) {
  let anchor: number | undefined;
  const ran = await withEnv(
    {
      PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
      PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
      PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: undefined,
      PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: undefined,
      PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: String(SHARE_ALLOWANCE_MS),
      PI_ENSEMBLE_CYCLE_DEADLINE: String(
        ON_NOW + SHARE_ALLOWANCE_MS + directGateReserveMs(undefined, 0) + o.room,
      ),
    },
    () =>
      runDirectCase({
        turns: [{ writes: SOURCE_WRITE }],
        directFirst: true,
        telemetryGate: { verify: o.verify, testDir: "tests" },
        telemetry: {
          exec: gitExec,
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
          fetchIssueBody: async () => o.body,
        },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
        // Anchored at the engine's first reading, after the repo exists.
        now: () => {
          anchor ??= Date.now();
          return ON_NOW + (Date.now() - anchor);
        },
      }),
  );
  const steps = ran.result.run.steps;
  return { direct: steps.find((s) => s.state === "direct")?.outcome };
}

// ── (S1) the command criteria leg is on the gate's clock ───────────────────────
// The tiers are instant; the one `command` criterion never ends on its own (`tail -f`, self-bounded
// at 120 s). On the gate's clock, the run is killed at the share and the leg names the deadline.
{
  const body = renderPiSpec({
    problem: SPEC.problem,
    size: "S",
    criteria: [
      { id: "AC1", text: "retries a transient failure twice", verify: "test" },
      {
        id: "AC2",
        text: "the existing retry test still passes",
        verify: "command",
        command: "tests/retry_test.ts",
      },
    ],
  });
  const started = Date.now();
  const r = await slowGateRun({
    verify: { ...PROJECT_SUITE, fast: "true", test: "timeout 120 tail -f {file}" },
    room: 40_000,
    body,
  });
  const ms = Date.now() - started;
  const reason = String(r.direct?.kind === "delivered" ? r.direct.directVerify?.reason : "");
  assert(
    /command criteria: the cycle deadline/.test(reason),
    `(S1) the command leg was cut, naming the deadline (got ${reason.slice(0, 300)})`,
  );
  const why =
    r.direct?.kind === "delivered" ? (r.direct.directVerify?.commandNotRunnable?.AC2 ?? "") : "";
  assert(why !== "", "(S1) the record says why AC2 did not run, so the PR can tabulate it");
  assert(ms < 100_000, `(S1) the criterion did not run out its own budget (${String(ms)} ms)`);
}

// ── (S3) the per-criterion timeouts are the single call's ─────────────────────
{
  const crit = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `AC${String(i + 1)}`,
      text: "an existing test still passes",
      verify: "command" as const,
      command: `tests/t${String(i)}.sh`,
    }));
  const empty = async () => ({ executed: {}, notRunnable: {} });
  // A roomy gate clock: each run gets the 120 s test timeout, never the 600 s tier budget.
  const seen: number[] = [];
  const roomy = await commandsOnClock(
    crit(2),
    () => 3_600_000,
    () => 3_600_000,
    async (_b, ms) => {
      seen.push(ms);
      return empty();
    },
  );
  assert(
    roomy.ok && seen.length === 2 && seen.every((ms) => ms === TEST_TIMEOUT_MS),
    `(S3) each criterion gets the ${String(TEST_TIMEOUT_MS)} ms test timeout (${seen.join(",")})`,
  );
  // A tight gate clock wins over the test timeout.
  const tight: number[] = [];
  await commandsOnClock(
    crit(1),
    () => 5_000,
    () => 5_000,
    async (_b, ms) => {
      tight.push(ms);
      return empty();
    },
  );
  assert(tight[0] === 5_000, `(S3) the gate's clock bounds a run below it (${String(tight[0])})`);
  // ONE 600 s budget across the leg: each run spends 250 s, so the third gets the 100 s left and the
  // fourth is refused with the single call's own words.
  let t = 0;
  const shared: number[] = [];
  const spent = await commandsOnClock(
    crit(4),
    () => 3_600_000,
    () => 3_600_000,
    async (_b, ms) => {
      shared.push(ms);
      t += 250_000;
      return empty();
    },
    () => t,
  );
  assert(
    shared.join(",") === `${String(TEST_TIMEOUT_MS)},${String(TEST_TIMEOUT_MS)},100000`,
    `(S3) the tier budget is shared, not restarted per criterion (${shared.join(",")})`,
  );
  assert(
    !spent.ok && spent.why === "command criteria exceeded 600s",
    `(S3) its exhaustion is the single call's refusal (${spent.ok ? "ok" : spent.why})`,
  );
}

rmSync(tmp, { recursive: true, force: true });
cleanupRoots();
process.exit(failed);
