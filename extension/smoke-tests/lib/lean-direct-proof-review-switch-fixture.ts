/** Shared rows for the direct proof-review switch and its durable-record tests. */
import {
  DIRECT_REVIEW_SKIP_ENV,
  DIRECT_REVIEW_SKIP_LAND_ENV,
} from "../../src/lean-direct-proof-review-switch.ts";
import { leanIssueResult } from "../../src/headless/work-lean-result.ts";
import { defaultConfig } from "../../src/lean/config.ts";
import { type LeanRun, type Step, createRun } from "../../src/lean/state.ts";
import { TEST_ONLY, gated } from "./lean-direct-certificate-run-rig.ts";
import { direct, reviewer } from "./lean-direct-proof-fixture.ts";
import { BRANCH } from "./lean-review-fixtures.ts";

export interface RunCaseOpts {
  land?: boolean;
  skipLanding?: boolean;
  operatorDecision?: boolean;
  recordedArm?: boolean;
  readyPr?: (repoRoot: string, pr: number, listed: string) => Promise<undefined>;
  reviewNote?: (repoRoot: string, pr: number, text: string) => Promise<void>;
  omitReviewNote?: boolean;
  env?: Record<string, string | undefined>;
}

export const runCase = (value: string | undefined, opts: RunCaseOpts = {}) =>
  direct(
    reviewer({}, "REVIEW: DONE"),
    {
      fetchIssueBody: async () => TEST_ONLY,
      loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
      ...(opts.readyPr === undefined ? {} : { readyPr: opts.readyPr }),
      ...(opts.omitReviewNote === true
        ? {}
        : { reviewNote: opts.reviewNote ?? (async () => {}) }),
    },
    () => {},
    (ctx) => {
      gated()(ctx);
      if (opts.operatorDecision === true) ctx.run.callerMerge = "allowed";
      const published = ctx.steps.find((step) => step.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
      if (opts.recordedArm === true)
        ctx.steps.push({
          key: ctx.stepKey,
          state: "review",
          startedAt: 3,
          progress: {
            directReviewSwitchedOff: { name: DIRECT_REVIEW_SKIP_ENV, value: "1" },
          },
        });
    },
    {
      ...opts.env,
      [DIRECT_REVIEW_SKIP_ENV]: value,
      PI_ENSEMBLE_LEAN_DIRECT_LAND: opts.land === true ? "1" : undefined,
      [DIRECT_REVIEW_SKIP_LAND_ENV]: opts.skipLanding === true ? "1" : undefined,
      PI_ENSEMBLE_LEAN_DIRECT_CERTIFY: undefined,
    },
  );

export const reviewSteps = (r: Awaited<ReturnType<typeof runCase>>): Step[] => [
  {
    key: "7:direct:0",
    state: "direct",
    startedAt: 1,
    outcome: { kind: "delivered", directHead: r.head },
  },
  {
    key: "7:publish:0",
    state: "publish",
    startedAt: 2,
    outcome: {
      kind: "ok",
      publishedHead: r.head,
      prUrl: "https://github.com/o/r/pull/42",
      draft: true,
    },
  },
  { key: "7:review:0", state: "review", startedAt: 3, outcome: r.outcome },
];

export const resultFor = (r: Awaited<ReturnType<typeof runCase>>, steps: Step[]) => {
  const run: LeanRun = {
    ...createRun({ issue: 7, version: "test", models: {}, baseSha: r.baseSha, branch: BRANCH }),
    state: "handed-back",
    steps: [
      ...steps,
      {
        key: "7:handback:0",
        state: "handback",
        startedAt: 4,
        outcome: { kind: "done", posted: true, report: "handed back" },
      },
    ],
    result: { code: 10, reason: "handed back" },
  };
  return leanIssueResult(run, 10);
};
