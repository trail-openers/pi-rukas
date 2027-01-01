#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-direct-ci-repair-room — a red `ci` buys no repair that cannot finish before the
 * run's deadline (#3502).
 *
 *  - (SHORT) a check failed at the head, and the last gate took 30 minutes with 20 left above the handoff
 *    allowance: the red buys no repair, its reason ends with the `no repair` line, and the run hands back;
 *  - (ROOM) the same red with hours left buys the repair, as before;
 *  - (NO DEADLINE) a run with no deadline keeps the count alone;
 *  - (NOT FAILED) a red that is about the PR, not the head, was never a repair and says nothing of one;
 *  - (EXCUSE REFUSED) the checks pass but the full tier is red and the base excuse was refused, the
 *    other red that buys a repair: with too little time left it buys none either, and says why last.
 *
 * Offline: the forge is a recorder answering with captured `gh` payloads, git is the fixture's own repo.
 */

import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import type { Forge } from "../src/forge-types.ts";
import type { CiDeps } from "../src/lean/ci-deps.ts";
import { ciOutcome } from "../src/lean/ci.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { handoffAllowanceMs } from "../src/lean/deadline.ts";
import { next } from "../src/lean/machine.ts";
import { outcomeProblem } from "../src/lean/state-outcome.ts";
import type { LeanRun, Outcome } from "../src/lean/state.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { run as ciRun } from "./lib/lean-ci-recorder.ts";
import { ROOTS, ciLandLog } from "./lib/lean-ci-land-fixture.ts";
import { REAL_CHECKS_FAIL, realPrViewReply } from "./lib/lean-gh-payloads.ts";

const SWITCH = "PI_ENSEMBLE_LEAN_DIRECT_LAND";
const MIN = 60_000;
let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** The route `next` takes from `ci` on `outcome`, with the land switch on. */
function routeOf(run: LeanRun, outcome: Outcome): string {
  const prior = process.env[SWITCH];
  process.env[SWITCH] = "1";
  try {
    return next({ ...run, state: "ci" }, outcome).state;
  } finally {
    if (prior === undefined) Reflect.deleteProperty(process.env, SWITCH);
    else process.env[SWITCH] = prior;
  }
}

/** Drive `ci` for issue `issue` over a failed check, `left` ms before the deadline (none when undefined). */
async function redCi(
  issue: number,
  left: number | undefined,
  view: Record<string, unknown> = {},
): Promise<{ outcome: Outcome; route: string }> {
  const f = ciLandLog(issue);
  const direct = f.ctx.steps.find((s) => s.state === "direct")?.outcome;
  if (direct === undefined) throw new Error("the fixture's log holds no direct step");
  direct.directVerify = {
    verdict: "green",
    reason: "green",
    verifiedHead: f.head,
    legSeconds: { fast: 30 * 60 },
  } as never;
  direct.dispatches = [{ role: "developer", ms: MIN, ok: true, usage: {} }] as never;
  if (left !== undefined) f.ctx.run.deadlineMs = f.ctx.now() + left;
  f.ctx.run.counters.buildAttempts = 1;
  const deps: CiDeps = {
    exec: async (cmd, o) => {
      if (cmd.startsWith("gh pr view ")) return { stdout: realPrViewReply(f.head, view) };
      if (cmd.startsWith("gh pr checks ")) return { stdout: JSON.stringify(REAL_CHECKS_FAIL) };
      if (cmd === "git") {
        const r = spawnSync("git", (o?.argv ?? []) as string[], {
          cwd: String(o?.cwd ?? f.repoRoot),
          encoding: "utf8",
          env: gitTestEnv(),
        });
        if (r.status !== 0) throw new Error(`git: ${r.stderr ?? ""}`);
        return { stdout: r.stdout ?? "" };
      }
      return { stdout: "" };
    },
    loadConfig: async () => ({ ...defaultConfig(), verify: { full: "true" } }),
    tierTimeoutMs: 5_000,
    sleep: async (ms) => {
      f.tick(ms);
    },
    now: () => f.ctx.now(),
    forge: async () => ({ forge: "github" }) as unknown as Forge,
  };
  const outcome = await ciOutcome(f.ctx, deps);
  return { outcome, route: routeOf(f.ctx.run, outcome) };
}

// (SHORT) a 30-minute gate, 20 minutes left above the allowance: no repair, and the reason says why.
{
  const { outcome, route } = await redCi(901, handoffAllowanceMs() + 20 * MIN);
  const said = outcome.reason ?? "";
  assert(
    outcome.kind === "red" &&
      outcome.ciFailed === undefined &&
      route === "handback" &&
      said.startsWith("checks not passing") &&
      said.includes("\nno repair: the cycle deadline leaves 28 min;") &&
      said.endsWith("under the last gate's 30 min") &&
      outcomeProblem(outcome, "ci") === undefined,
    `(SHORT) a red ci buys no repair that cannot finish (${route}: ${said})`,
  );
}

// (ROOM) ten hours left: the failed check buys its repair.
{
  const { outcome, route } = await redCi(902, 600 * MIN);
  assert(
    outcome.ciFailed === true &&
      route === "direct" &&
      !(outcome.reason ?? "").includes("no repair"),
    `(ROOM) with time left a red ci buys a repair (${route}: ${outcome.reason})`,
  );
}

// (NO DEADLINE) no deadline: the count alone decides.
{
  const { outcome, route } = await redCi(903, undefined);
  assert(
    outcome.ciFailed === true && route === "direct",
    `(NO DEADLINE) a run with no deadline keeps the count alone (${route}: ${outcome.reason})`,
  );
}

// (NOT FAILED) a PR that is not open is a red about the PR: no repair to refuse, so nothing is said.
{
  const { outcome, route } = await redCi(904, handoffAllowanceMs() + 20 * MIN, { state: "CLOSED" });
  assert(
    outcome.kind === "red" &&
      outcome.ciFailed === undefined &&
      route === "handback" &&
      !(outcome.reason ?? "").includes("no repair"),
    `(NOT FAILED) a red about the PR says nothing about a repair (${outcome.reason})`,
  );
}

// (EXCUSE REFUSED) the checks pass, the full tier is red at the head, and the base printed another
// failure, so the excuse is refused: the same red that buys a repair, asked the same room. The case is
// the excuse suite's own first row, driven through its recorder, with a 30-minute gate on the log.
{
  const FAIL = "FAIL src/math.test.ts > adds two numbers";
  const OTHER = "FAIL src/other.test.ts > a different check";
  const NOW = 4; // the fixture's frozen clock
  const gate = { verdict: "green", fullSatisfied: false, legSeconds: { fast: 30 * 60 } };
  const refused = (deadlineMs: number | undefined) =>
    ciRun({
      full: "tier",
      tierExit: 1,
      tierStdout: `${FAIL}\n`,
      baseTierOutput: `${OTHER}\n`,
      gate: gate as never,
      ...(deadlineMs === undefined ? {} : { deadlineMs }),
    });
  const short = await refused(NOW + handoffAllowanceMs() + 20 * MIN);
  const said = short.outcome?.reason ?? "";
  const last = said.split("\n").at(-1) ?? "";
  assert(
    short.outcome?.kind === "red" &&
      short.outcome.ciFailed === undefined &&
      said.includes("\nbase excuse refused: the head printed a line the base did not:") &&
      last.startsWith("no repair: the cycle deadline leaves 28 min;") &&
      last.endsWith("under the last gate's 30 min") &&
      outcomeProblem(short.outcome, "ci") === undefined,
    `(EXCUSE REFUSED) a refused excuse buys no repair that cannot finish (${said.slice(-200)})`,
  );
  const open = await refused(undefined);
  assert(
    open.outcome?.kind === "red" &&
      open.outcome.ciFailed === true &&
      !(open.outcome.reason ?? "").includes("no repair"),
    `(EXCUSE REFUSED) with no deadline the refused excuse still buys its repair (${open.outcome?.reason})`,
  );
}

for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
process.exit(exit);
