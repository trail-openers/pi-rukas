#!/usr/bin/env bun
/**
 * lean #2760 judge round — two ways the direct gate could still cost the review, closed.
 *
 *   (S1) the `command` criteria leg runs on the gate's clock: a criterion that would outlive the
 *        gate's share is cut, recorded as a refusal naming the deadline, and the proof review runs;
 *   (S2) a proof-fix round under an `unknown` baseline whose after-gate saw the suite red at the head
 *        (two runs) before its base probe was cut is rejected and not pushed (`redAtHead`);
 *   (S3) the per-criterion split keeps the single-call timeouts: each run gets at most the 120 s test
 *        timeout (or less, by the gate's clock), and ONE 600 s budget spans the whole leg.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { commandsOnClock } from "../src/lean-direct-command.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { TEST_TIMEOUT_MS } from "../src/lean/specify-proof.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { slowGateRun } from "./lib/lean-direct-gate-share-fixture.ts";
import { ISSUE, ON, children } from "./lib/lean-direct-proof-fix-fixture.ts";
import { SUBTRACT_CHECK, direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { PROJECT_SUITE } from "./lib/lean-direct-rows.ts";
import { BRANCH, cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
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

// ── (S1) the command criteria leg is on the gate's clock ───────────────────────
// The tiers are instant; the one `command` criterion never ends on its own (`tail -f`, self-bounded
// at 120 s). Off the clock, the leg runs its own 600 s budget past the gate's share and the review
// opens inside its reserve; on it, the run is killed at the share and the leg names the deadline.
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
  const why = r.direct?.directVerify?.commandNotRunnable?.AC2 ?? "";
  assert(why !== "", "(S1) the record says why AC2 did not run, so the PR can tabulate it");
  assert(ms < 100_000, `(S1) the criterion did not run out its own budget (${String(ms)} ms)`);
  const said = `${r.review?.reason ?? ""} ${r.review?.message ?? ""}`;
  assert(
    r.review?.kind === "done" && r.reviewers === 1 && !/review incomplete/.test(said),
    `(S1) the proof review ran (got ${r.review?.kind}: ${said.slice(0, 300)})`,
  );
}

// ── (S2) unknown → unknown-but-red-at-head rejects the round ─────────────────────
// The direct step's record says `unknown`. The fix round turns the blocking check green; its gate's
// tier is red at the head on both runs, and the base probe (its third run) moves the clock past the
// deadline, so the gate is `unknown` with `redAtHead`. Accepting that would push a round that broke
// the project's tests.
{
  const count = path.join(tmp, "tier-runs");
  const marker = path.join(tmp, "probe-ran");
  const tier = `n=$(cat ${count} 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${count}; [ $n -ge 3 ] && touch ${marker}; echo "AssertionError: the suite is red"; exit 1`;
  const deadline = 10 * 3_600_000;
  const r = await direct(
    children(
      reviewer(
        { "proof-checks/b.sh": SUBTRACT_CHECK },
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
      loadConfig: async () => ({ ...defaultConfig(), verify: { fast: tier } }),
    },
    () => {},
    (ctx) => {
      const step = ctx.steps.find((s) => s.state === "direct");
      if (step?.outcome?.kind === "delivered")
        step.outcome.directVerify = { verdict: "unknown", reason: "direct verify: a leg was cut" };
      ctx.run.deadlineMs = deadline;
      ctx.now = () => (existsSync(marker) ? deadline - 1 : 1);
    },
    ON,
  );
  const runs = existsSync(count) ? Number(readFileSync(count, "utf8").trim()) : 0;
  const said = r.outcome?.reason ?? r.outcome?.message ?? r.threw?.message ?? "";
  assert(runs === 3, `(S2) precondition: two head runs and the base probe ran (${String(runs)})`);
  assert(
    /unknown with the suite red at the head/.test(said),
    `(S2) the round is rejected for the red-at-head reading (${said.slice(0, 400)})`,
  );
  assert(
    git(r.repoRoot, "rev-parse", `origin/${BRANCH}`) === r.head,
    "(S2) and the round was not pushed",
  );
}

// ── (S3) the per-criterion timeouts are the single call's ─────────────────────────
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
