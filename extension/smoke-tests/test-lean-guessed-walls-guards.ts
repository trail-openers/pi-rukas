#!/usr/bin/env bun
/**
 * lean #2759 fix round — what still bounds work once the guessed walls are gone.
 *
 *   (H1a) the direct gate is clamped to the host deadline: a gate on a near deadline is cut to
 *         `unknown` with the deadline named, and the head still ships;
 *   (H1c) #2760: a slow suite near the deadline leaves the proof review its room — the gate is cut
 *         first, and the review runs (not "review incomplete … reserve"), so the head ships reviewed;
 *   (H1d) the gate's reserve is derived: the review reserve plus half the room above the review's line;
 *   (H1b) the proof-fix loop asks the step's stop before it starts a round's gate;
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
import { execp } from "../src/exec.ts";
import { directGateReserveMs, directGateWallMs } from "../src/lean-direct-gate-wall.ts";
import { defaultConfig, loadWorkConfig } from "../src/lean/config.ts";
import { reviewOutcome } from "../src/lean/review.ts";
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
import { put } from "./lib/lean-build-fixture.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { ON_NOW, ON_SPEC_BODY, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { ISSUE, ON, children } from "./lib/lean-direct-proof-fix-fixture.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { PROJECT_SUITE, SOURCE_WRITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";
import { BRANCH, cleanupRoots, depsWith, git } from "./lib/lean-review-fixtures.ts";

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
    `(H1a) publish ran after the gate (got ${JSON.stringify(publish?.outcome ?? ran.result.run.stopReason ?? null).slice(0, 300)})`,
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

// ── (H1c) #2760: a slow suite near the deadline still lets the proof review run ──
// Real time from the fixture's epoch, 30 s of room above the review's own stop line (the handoff
// allowance plus the review reserve). The suite sleeps far past that. A gate that may run to the
// review's stop line takes all 30 s and the proof review opens inside its reserve; a gate that keeps
// the review its share is cut first, publish pushes, and the one proof reviewer is dispatched.
{
  const allowance = 2_000;
  const reserve = 15 * 60_000;
  const room = 30_000;
  const started = Date.now();
  let reviewers = 0;
  const ran = await withEnv(
    {
      PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
      PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
      PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: undefined,
      PI_ENSEMBLE_LEAN_DIRECT_REVIEW: undefined,
      PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: undefined,
      PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: String(allowance),
      PI_ENSEMBLE_CYCLE_DEADLINE: String(ON_NOW + allowance + reserve + room),
    },
    () =>
      runDirectCase({
        turns: [{ writes: SOURCE_WRITE }],
        directFirst: true,
        telemetryGate: {
          verify: { ...PROJECT_SUITE, fast: "sleep 90; ./run-all.sh" },
          testDir: "tests",
        },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
        now: () => ON_NOW + (Date.now() - started),
        review: (ctx) =>
          reviewOutcome(
            ctx,
            depsWith({
              exec: gitExec as never,
              fetchIssueBody: async () => ON_SPEC_BODY,
              loadConfig: (root, base) => loadWorkConfig(execp, root, base),
              dispatch: async (spec, o) => {
                reviewers++;
                return reviewer({}, "REVIEW: DONE")(spec, o);
              },
            }),
          ),
      }),
  );
  const steps = ran.result.run.steps;
  const oc = steps.find((s) => s.state === "direct")?.outcome;
  assert(
    oc?.kind === "delivered" && oc.directVerify?.verdict === "unknown",
    `(H1c) the direct head was delivered with its gate cut (got ${JSON.stringify(oc?.directVerify)})`,
  );
  const publish = steps.find((s) => s.state === "publish")?.outcome;
  assert(
    publish !== undefined && publish.kind !== "error",
    `(H1c) publish ran (got ${JSON.stringify(publish ?? null).slice(0, 200)})`,
  );
  const review = steps.find((s) => s.state === "review")?.outcome;
  const said = `${review?.reason ?? ""} ${review?.message ?? ""}`;
  assert(
    review?.kind === "done" && !/review incomplete|reserve/.test(said),
    `(H1c) the proof review ran, not stopped inside its reserve (got ${review?.kind}: ${said.slice(0, 300)})`,
  );
  assert(reviewers === 1, `(H1c) the one proof reviewer was dispatched (${String(reviewers)})`);
  const delivered = oc?.kind === "delivered" ? (oc.directHead ?? "") : "";
  assert(
    delivered !== "" &&
      /^direct proof review at /.test(review?.reason ?? "") &&
      (review?.reason ?? "").includes(delivered.slice(0, 12)),
    `(H1c) the head that shipped is the head the review judged (${delivered.slice(0, 12)})`,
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
});

// ── (H1b) the proof-fix loop does not start a gate past its stop ────────────
{
  const marker = path.join(tmp, "stop");
  const count = path.join(tmp, "green-runs");
  const gateRuns = path.join(tmp, "gate-runs");
  // Red until fixed; once fixed, its third green run (the round's last re-run) makes the step's stop
  // live — after the checks and before the gate.
  const check = `if grep -qs "a + b" feature.ts; then n=$(cat ${count} 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${count}; [ $n -ge 3 ] && touch ${marker}; exit 0; fi; echo "AssertionError: add() subtracts"; exit 1\n`;
  const deadline = 10 * 3_600_000;
  const r = await direct(
    children(
      reviewer(
        { "proof-checks/b.sh": check },
        "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | add subtracts\nREVIEW: DONE",
      ),
      [
        (wt) => {
          put(wt, "feature.ts", "export const add = (a: number, b: number) => a + b;\n");
          return "fixed add";
        },
      ],
    ),
    undefined,
    {
      fetchIssueBody: async () => ISSUE,
      // The gate's one tier counts its runs, so a gate the loop started is visible.
      loadConfig: async () => ({ ...defaultConfig(), verify: { fast: `echo x >> ${gateRuns}` } }),
    },
    () => {},
    (ctx) => {
      ctx.run.deadlineMs = deadline;
      ctx.now = () => (existsSync(marker) ? deadline - 1 : 1);
    },
    ON,
  );
  const origin = git(r.repoRoot, "rev-parse", `origin/${BRANCH}`);
  const gates = existsSync(gateRuns) ? readFileSync(gateRuns, "utf8").trim().split("\n").length : 0;
  assert(
    existsSync(marker),
    "(H1b) precondition: the round's checks ran green and the stop went live",
  );
  assert(gates === 0, `(H1b) no gate leg ran after the stop (${String(gates)} runs)`);
  assert(origin === r.head, "(H1b) and the unverified round was not pushed");
  assert(
    /stopped before its gate/.test(r.outcome?.reason ?? r.outcome?.message ?? ""),
    `(H1b) the reason says the round stopped before its gate (${r.outcome?.reason ?? r.threw?.message})`,
  );
}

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
