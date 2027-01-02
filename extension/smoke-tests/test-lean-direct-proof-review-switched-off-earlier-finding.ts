#!/usr/bin/env bun
import assert from "node:assert/strict";
import { defaultConfig } from "../src/lean/config.ts";
import { directLandRefusal } from "../src/lean-direct-land.ts";
import { certify } from "../src/lean-direct-certificate.ts";
import type { Step } from "../src/lean/state.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { TEST_ONLY, gated } from "./lib/lean-direct-certificate-run-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";

try {
  const row = await direct(
    reviewer({}, "REVIEW: DONE"),
    {
      fetchIssueBody: async () => TEST_ONLY,
      loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
      reviewNote: async () => {},
      readyPr: async () => undefined,
    },
    () => {},
    (ctx) => {
      ctx.run.callerMerge = "allowed";
      ctx.stepKey = "7:review:1";
      const head = ctx.steps.find((step) => step.state === "direct")?.outcome?.directHead;
      assert(head !== undefined);
      const priorCertificate = certify({
        head,
        gate: {
          from: "direct",
          head,
          verdict: "green",
          cut: false,
          certifySwitchedOff: false,
          legSeconds: null,
          roster: { total: 1, failed: 0, baseVersionRed: 0, editedFiles: [] },
        },
        criteria: { commands: {}, manual: 0, test: 0 },
        review: {
          switchedOff: false,
          complete: true,
          refMoved: false,
          blocking: 1,
          unproven: 0,
          refused: 0,
          witnesses: null,
        },
        autoMerge: null,
        authorAllowed: null,
        gateFiles: [],
        shas: { direct: head, gate: head, reviewed: head, published: head, origin: head, worktree: head, pr: null },
      });
      ctx.steps.push({
        key: "7:review:0",
        state: "review",
        startedAt: 3,
        outcome: {
          kind: "done",
          directCertificate: priorCertificate,
          proofBlocking: [
            {
              severity: "CRITICAL",
              claim: "an earlier critical finding is still present",
              check: "proof-checks/prior.sh",
              command: "bash proof-checks/prior.sh",
              checkText: "echo 'AssertionError: prior finding remains'; exit 1\n",
              regression: true,
            },
          ],
        },
      });
      gated()(ctx);
      const published = ctx.steps.find((step) => step.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
    },
    {
      PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP: "1",
      PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP_LAND: "1",
      PI_ENSEMBLE_LEAN_DIRECT_LAND: "1",
      PI_ENSEMBLE_LEAN_DIRECT_CERTIFY: undefined,
    },
  );
  assert(row.outcome !== undefined);
  const steps: Step[] = [
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 1,
      outcome: { kind: "delivered", directHead: row.head },
    },
    { key: "7:review:1", state: "review", startedAt: 4, outcome: row.outcome },
  ];
  await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" }, async () => {
    assert.notEqual(
      directLandRefusal(steps, row.head),
      undefined,
      "an earlier blocking finding must still withhold a skipped head",
    );
  });
  assert.equal(
    row.outcome.directCertificate?.causes.includes("finding-remaining"),
    true,
    "a skipped review must not forget an earlier blocking finding",
  );
} finally {
  cleanupRoots();
}
console.log("✓ skipped review preserves earlier blocking findings");
