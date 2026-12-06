#!/usr/bin/env bun
/**
 * The ci retry cap: the producer and the router must agree on the boundary.
 *
 * Two defects, one symptom. `runCi` raised the `ci-retry` cap when
 * `nextCount > MAX_CI_RETRIES` while `routeCiTier` parks at
 * `ciRetryCount >= maxCiRetries`. At exactly the cap — the round the router
 * actually parks on — the producer recorded NO `cap-hit`, so the tail was a
 * bare `ci-status: failure`, `nextStep` handed off anyway, and the handoff
 * reported the generic "the cycle stopped without recording the gate that
 * stopped it" cause. Twelve parked cycles on a second repository, none of them
 * naming why.
 *
 * And nothing recorded WHY a run was demoted. When the ops agent claims
 * `ci-status: success` and the driver's own `gh` read contradicts it, the
 * claim is demoted to failure — but the state only ever said "CI failed on
 * every retry", so "CI is red" and "CI was green and the driver's read
 * disagreed about something else" were indistinguishable to the operator.
 *
 * Both arms are driven through the real `runCi` with injected seams (no Pi
 * child), the way `test-work-driver-279-integration.ts` drives it.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { MAX_CI_RETRIES, nextStep, type DriverContext } from "../src/work-driver-context.ts";
import { causeForCycle } from "../src/work-driver-cause-for.ts";
import { explainCap } from "../src/work-driver-explain.ts";
import { renderHandoffMarkdown } from "../src/work-driver-handoff-markdown.ts";
import { runCi } from "../src/work-driver-stepback-ci.ts";
import { initialState, type WorkEvent, type WorkState } from "../src/workflow-state.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) {
    console.log(`✓ ${msg}`);
  } else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const root = mkdtempSync(path.join(tmpdir(), "pi-ens-ci-cap-"));
// biome-ignore lint/suspicious/noExplicitAny: only the fields under test matter
const fakePi = { sendUserMessage: () => undefined } as any;

const FAILING_CHECKS = JSON.stringify([{ name: "test", state: "FAILURE", bucket: "fail" }]);
const PR_STATE = JSON.stringify({
  mergeStateStatus: "CLEAN",
  state: "OPEN",
  headRefOid: "a".repeat(40),
  author: { login: "dev" },
});

/**
 * A ci context whose ops agent claims success and whose `gh` read contradicts
 * it — the demotion path. `verifyFull` makes the tier's command fail, which is
 * the OTHER producer of the same cap (it returns before the ops dispatch).
 */
function ciCtx(opts: { verifyFull?: boolean }) {
  const ctx = {
    host: fakePi,
    repoRoot: root,
    issue: 9001,
    forge: { forge: "github" },
    verifyExecFn: async (cmd: string) => {
      if (cmd === "cargo test --workspace") throw new Error("test result: FAILED. 3 failed");
      if (cmd.startsWith("gh pr view")) return { stdout: PR_STATE };
      if (cmd.startsWith("gh pr checks")) return { stdout: FAILING_CHECKS };
      return { stdout: "" };
    },
    dispatchFn: async () => ({
      role: "ops",
      ok: true,
      text: "ci-status: success",
      toolUses: [],
      ms: 1,
      exitCode: 0,
    }),
    // biome-ignore lint/suspicious/noExplicitAny: partial context is sufficient
  } as any as DriverContext;
  return ctx;
}

function ciState(ciRetryCount: number): WorkState {
  const s = initialState(9001);
  s.pipelineState.currentStep = "ci";
  s.pipelineState.lastCompletedStep = "lens-review";
  s.pipelineState.branchName = "feature/issue-9001-x";
  s.pipelineState.prNumber = 77;
  s.pipelineState.worktrees = { default: root };
  s.pipelineState.ciRetryCount = ciRetryCount;
  return s;
}

const stepOf = (s: WorkState): string => {
  const d = nextStep(s);
  return d.kind === "step" ? d.step : d.kind;
};

const tailOf = (s: WorkState): WorkEvent | undefined => s.eventLog[s.eventLog.length - 1];

try {
  // ═════════════════════════════════════════════════════════════════════════
  console.log("1. the ops claim is demoted by the driver's own gh read");
  {
    const prev = process.env.PI_ENSEMBLE_VERIFY_FULL;
    process.env.PI_ENSEMBLE_VERIFY_FULL = "0";
    try {
      const out = await runCi(ciCtx({}), ciState(0), Date.now());
      const tail = tailOf(out);
      assert(
        tail?.kind === "ci-status" && tail.status === "failure",
        `an ops "ci-status: success" with a failing check is recorded as failure (got ${tail?.kind}/${
          tail?.kind === "ci-status" ? tail.status : "?"
        })`,
      );
    } finally {
      if (prev === undefined) delete process.env.PI_ENSEMBLE_VERIFY_FULL;
      else process.env.PI_ENSEMBLE_VERIFY_FULL = prev;
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  console.log("2. the parking round records its cap-hit — at the boundary too");
  {
    const prev = process.env.PI_ENSEMBLE_VERIFY_FULL;
    process.env.PI_ENSEMBLE_VERIFY_FULL = "0";
    try {
      // Every round the router could park on, including the one exactly at the
      // cap (ciRetryCount reaching MAX_CI_RETRIES), which parked with NO cap
      // recorded: the handoff then had no gate to name.
      for (let start = 0; start <= MAX_CI_RETRIES + 1; start++) {
        const out = await runCi(ciCtx({}), ciState(start), Date.now());
        const count = out.pipelineState.ciRetryCount ?? 0;
        const routes = stepOf(out);
        const tail = tailOf(out);
        const parks = count >= MAX_CI_RETRIES;
        assert(
          routes === (parks ? "handoff" : "develop"),
          `a demoted ci failure at ciRetryCount=${count} routes to ${
            parks ? "handoff" : "develop"
          } (got ${routes})`,
        );
        if (parks) {
          assert(
            tail?.kind === "cap-hit" && tail.cap === "ci-retry",
            `…and the round the router parks on records the ci-retry cap-hit as the tail (got ${
              tail?.kind ?? "no event"
            })`,
          );
          assert(
            out.eventLog.some((e) => e.kind === "cap-hit" && e.cap === "ci-retry"),
            "…so the state file carries the cap for every surface that reads it",
          );
        }
      }
    } finally {
      if (prev === undefined) delete process.env.PI_ENSEMBLE_VERIFY_FULL;
      else process.env.PI_ENSEMBLE_VERIFY_FULL = prev;
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  console.log("3. the demotion reason is recorded, and it reaches the handoff");
  {
    const prev = process.env.PI_ENSEMBLE_VERIFY_FULL;
    process.env.PI_ENSEMBLE_VERIFY_FULL = "0";
    try {
      const out = await runCi(ciCtx({}), ciState(MAX_CI_RETRIES - 1), Date.now());
      const tail = tailOf(out);
      const evidence = tail?.kind === "cap-hit" ? (tail.evidence ?? "") : "";
      assert(
        /required checks failing: test/.test(evidence),
        `the cap-hit carries WHY the run was demoted (got ${JSON.stringify(evidence)})`,
      );
      const verdict = causeForCycle(out);
      assert(
        verdict !== undefined &&
          verdict.causeEvidence.some((l) => /required checks failing: test/.test(l)),
        `…the cause verdict's evidence names it, so every handoff surface prints it (got ${JSON.stringify(
          verdict?.causeEvidence,
        )})`,
      );
      assert(
        /required checks failing: test/.test(explainCap("ci-retry", out)),
        `and the cap sentence distinguishes a demoted run from a red one (got ${explainCap(
          "ci-retry",
          out,
        )})`,
      );
      const md = renderHandoffMarkdown(out, "github");
      assert(
        /required checks failing: test/.test(md),
        "and the GitHub handoff body says what the driver's own read found",
      );
      assert(
        !/review-round \(3 of 3\)/.test(md),
        "the handoff no longer asserts a review-round cap that never fired",
      );
    } finally {
      if (prev === undefined) delete process.env.PI_ENSEMBLE_VERIFY_FULL;
      else process.env.PI_ENSEMBLE_VERIFY_FULL = prev;
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  console.log("4. the verify-full arm raises its cap on the same boundary");
  {
    mkdirSync(path.join(root, ".pi"), { recursive: true });
    writeFileSync(path.join(root, ".pi", "verify-cmd-full"), "cargo test --workspace\n");
    for (let start = 0; start <= MAX_CI_RETRIES; start++) {
      const out = await runCi(ciCtx({ verifyFull: true }), ciState(start), Date.now());
      const count = out.pipelineState.ciRetryCount ?? 0;
      const parks = count >= MAX_CI_RETRIES;
      const tail = tailOf(out);
      assert(
        out.eventLog.some((e) => e.kind === "verify-full-status" && e.status === "failure"),
        `the failing full suite is recorded at ciRetryCount=${count}`,
      );
      assert(
        stepOf(out) === (parks ? "handoff" : "develop"),
        `…and the router parks at ciRetryCount=${count} exactly when the count says it should (got ${stepOf(
          out,
        )})`,
      );
      if (parks) {
        assert(
          tail?.kind === "cap-hit" && tail.cap === "ci-retry",
          `…with the cap-hit recorded as the tail at the boundary (got ${tail?.kind ?? "no event"})`,
        );
      }
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  console.log("5. a handoff with no cap-hit says so, with the true round");
  {
    const s = initialState(9001);
    s.pipelineState.currentStep = "handoff";
    s.pipelineState.reviewRound = 1;
    s.pipelineState.branchName = "feature/issue-9001-x";
    s.eventLog = [{ kind: "ci-status", at: 5, status: "failure" }];
    const md = renderHandoffMarkdown(s, "github");
    assert(
      !/review-round \(3 of 3\)/.test(md),
      "no cap recorded is never rendered as a review-round cap with a fabricated count",
    );
    assert(
      /no cap/i.test(md) && /\b1\b/.test(md),
      `…and it says no cap was recorded while reporting the true round (Cap line: ${
        md.split("\n").find((l) => l.startsWith("**Cap**")) ?? "?"
      })`,
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);
