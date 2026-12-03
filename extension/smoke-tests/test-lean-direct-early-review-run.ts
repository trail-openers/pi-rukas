/**
 * smoke-tests/test-lean-direct-early-review-run — the early proof reviewer across a whole run: the real
 * `direct` step, the real gate, `publish` and `review`, with the two children stubbed (#2676, #2800).
 *
 *  (6) the direct step buys the reviewer once its head exists and waits only for the gate: it ends,
 *      and publish runs, while the reviewer is still out; the review step then claims it;
 *  (7) the record shows the overlap: the reviewer's own start and end on the review's reason sit inside
 *      the direct step's window when the gate outlasts it, and the driver's checks of its reply start
 *      only after the direct step (and so the gate) ended;
 *  (8) a run that ends without claiming it aborts it in the engine's `finally`, and leaves no scratch
 *      tree.
 */
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { __setHostBudget, hostBudget } from "../src/host-resources.ts";
import { earlyReviewRecord, startEarlyReview } from "../src/lean-direct-early-review.ts";
import { loadWorkConfig } from "../src/lean/config.ts";
import { reviewOutcome } from "../src/lean/review.ts";
import type { Step } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { held, sidecarOf } from "./lib/lean-direct-early-fixture.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { ON_ISSUE, ON_NOW, ON_SPEC_BODY, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { PROJECT_SUITE, SOURCE_WRITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { type ReviewDeps, cleanupRoots, depsWith, result } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const tmp = mkdtempSync(path.join(tmpdir(), "lean-early-run-"));

type Gate = (cmd: string) => Promise<void>;

/** One whole run with the switch on; `reviewer` is the early child, `review` wraps the real step. */
async function run(o: {
  reviewer: ReviewDeps["dispatch"];
  /** Held before each of the gate's own (non-git) commands. */
  gate?: Gate;
  review?: (go: () => Promise<unknown>) => Promise<unknown>;
  /** The production wiring: the direct handler's own `startEarly`, with its own reviewer deps. */
  production?: true;
}) {
  let t = ON_NOW;
  let serial = 0;
  const deps = depsWith({
    exec: gitExec as never,
    fetchIssueBody: async () => ON_SPEC_BODY,
    loadConfig: (root, base) => loadWorkConfig(execp, root, base),
    dispatch: async (spec, d) => {
      serial++;
      void spec;
      void d;
      return result({ role: "developer", text: "REVIEW: DONE" });
    },
  });
  const ran = await withEnv(
    {
      PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
      PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
      PI_ENSEMBLE_LEAN_DIRECT_REVIEW: undefined,
      PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: undefined,
      PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0",
      PI_ENSEMBLE_LEAN_DIRECT_EARLY_REVIEW: "1",
      // The production reviewer's spawn is refused before any process starts.
      PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1",
      PI_ENSEMBLE_ALLOW_LIVE_SPAWN: undefined,
    },
    () =>
      runDirectCase({
        turns: [{ writes: SOURCE_WRITE }],
        directFirst: true,
        telemetryGate: { verify: { ...PROJECT_SUITE, fast: "true" }, testDir: "tests" },
        telemetry: {
          exec: async (cmd: string, x: Record<string, unknown> = {}) => {
            if (cmd !== "git") await o.gate?.(cmd);
            return gitExec(cmd, x);
          },
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
        now: () => ++t,
        ...(o.production === true
          ? {}
          : {
              early:
                (ctx: Parameters<typeof startEarlyReview>[0]) => (head: string, body?: string) =>
                  earlyReviewRecord(
                    startEarlyReview(ctx, { ...deps, dispatch: o.reviewer }, head, body ?? "", 8),
                  ),
            }),
        review: (ctx) => {
          const go = () => reviewOutcome(ctx, deps);
          return (o.review ?? go)(go) as ReturnType<typeof go>;
        },
      }),
  );
  const steps = ran.result.run.steps;
  const of = (state: Step["state"]) => steps.find((s) => s.state === state);
  const review = of("review");
  return {
    ran,
    serial,
    direct: of("direct"),
    review,
    reason: `${review?.outcome?.reason ?? ""}${review?.outcome?.message ?? ""}`,
    clock: () => t,
    scratch: () =>
      readdirSync(path.join(ran.repoRoot, ".worktrees")).filter((n) => /-proof-/.test(n)),
  };
}

/** The early reviewer's own window, as the review's reason records it. */
const windowOf = (reason: string): [number, number] | undefined => {
  const m = / earlyStartedAt=(\d+) earlyEndedAt=(\d+)/.exec(reason);
  return m === null ? undefined : [Number(m[1]), Number(m[2])];
};

// (6) the direct step does not wait for the reviewer.
{
  const child = held("REVIEW: DONE");
  // Released by the review step at the latest; the timer only keeps a waiting mutant from hanging.
  const safety = setTimeout(() => child.release(), 5_000);
  let released = false;
  let outAtReview: boolean | undefined;
  const r = await run({
    reviewer: child.dispatch,
    review: async (go) => {
      outAtReview = !child.aborted() && !released;
      released = true;
      child.release();
      return go();
    },
  });
  clearTimeout(safety);
  assert(
    outAtReview === true,
    "(6) the direct step and publish ended while the early reviewer was still out",
  );
  assert(
    r.direct?.outcome?.kind === "delivered" && r.direct.endedAt !== undefined,
    `(6) the direct step delivered (${r.direct?.outcome?.kind})`,
  );
  assert(
    r.review?.outcome?.kind === "done" && r.serial === 0 && windowOf(r.reason) !== undefined,
    `(6) the review claimed the early reply and bought nobody (${r.serial}: ${r.reason})`,
  );
  assert(r.scratch().length === 0, `(6) no scratch tree is left (${r.scratch().join()})`);
}

// (7) the record shows the overlap, and the driver's checks run only after the gate.
{
  const marker = path.join(tmp, "check-ran");
  let done: () => void = () => {};
  const reviewerDone = new Promise<void>((r) => {
    done = r;
  });
  let checkedBeforeReview: boolean | undefined;
  const r = await run({
    reviewer: async (spec) => {
      put(spec.cwd as string, "proof-checks/mark.sh", `echo ran >> '${marker}'\nexit 0\n`);
      done();
      return result({
        role: "developer",
        text: "FINDING: HIGH | proof-checks/mark.sh | sh proof-checks/mark.sh | a claim\nREVIEW: DONE",
      });
    },
    // The gate outlasts the reviewer: its own commands wait until the reviewer has answered.
    // (A reviewer that never comes ends the hold, so a late start fails the window, not the clock.)
    gate: () =>
      Promise.race([reviewerDone, new Promise<void>((r) => setTimeout(r, 8_000).unref())]),
    review: async (go) => {
      checkedBeforeReview = existsSync(marker);
      return go();
    },
  });
  const w = windowOf(r.reason);
  const d = r.direct;
  assert(
    w !== undefined &&
      d?.endedAt !== undefined &&
      d.startedAt <= w[0] &&
      w[0] <= w[1] &&
      w[1] <= d.endedAt,
    `(7) the reviewer's start and end sit inside the direct step's window (${JSON.stringify(w)} in ${d?.startedAt}..${d?.endedAt})`,
  );
  const early = d?.outcome?.directVerify?.earlyReview;
  assert(
    early?.bought === true && w !== undefined && early.startedAt === w[0],
    `(7) the direct step records the purchase and its start (${JSON.stringify(early)})`,
  );
  assert(
    checkedBeforeReview === false && existsSync(marker),
    "(7) the driver ran the claimed reviewer's check, and not before the direct step ended",
  );
  assert(
    r.review?.outcome?.kind === "done" && /findings=1/.test(r.reason) && r.serial === 0,
    `(7) the review is the claimed one's (${r.reason})`,
  );
}

// (8) a run that never claims it aborts it in the engine's `finally`.
{
  const child = held("REVIEW: DONE");
  const r = await run({
    reviewer: child.dispatch,
    review: async () => {
      throw new Error("the review step died");
    },
  });
  assert(child.aborted(), "(8) the unclaimed early reviewer is aborted when the run ends");
  assert(r.scratch().length === 0, `(8) its scratch tree is gone (${r.scratch().join()})`);
  assert(r.ran.result.state === "handed-back", `(8) the run ended (${r.ran.result.state})`);
  const end = sidecarOf(r.ran.repoRoot, ON_ISSUE);
  assert(
    end.length === 1 &&
      end[0]?.fate === "aborted" &&
      end[0]?.why === "unclaimed at review:error" &&
      (end[0]?.row as { role?: string } | undefined)?.role === "proof-reviewer",
    `(8) its end is recorded with its cost row and the step the run ended at (${JSON.stringify(end)})`,
  );
}

// (9) the production wiring: the direct handler's own start, its own reviewer deps. The child is refused
//     at spawn, so the review's claim reaches the child's failure only once head, base, issue body and
//     config were the review's own: `failed`, never `head`, `base`, `issue-body` or `config`.
{
  const saved = hostBudget();
  __setHostBudget({ ...saved, cpus: 8 });
  try {
    const r = await run({
      production: true,
      reviewer: async () => result({ role: "developer", text: "REVIEW: DONE" }),
    });
    const early = r.direct?.outcome?.directVerify?.earlyReview;
    assert(
      early?.bought === true,
      `(9) the production direct step bought the reviewer (${JSON.stringify(early)})`,
    );
    assert(
      r.reason.includes(" earlyDiscarded=failed") && r.serial === 1,
      `(9) same head, base, body and config; its failure falls back to one serial review (${r.reason})`,
    );
    const end = sidecarOf(r.ran.repoRoot, ON_ISSUE);
    assert(
      end[0]?.fate === "discarded" && end[0]?.why === "failed",
      `(9) the discard is recorded (${JSON.stringify(end)})`,
    );
  } finally {
    __setHostBudget(saved);
  }
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("test-lean-direct-early-review-run: all assertions passed");
