#!/usr/bin/env bun
import assert from "node:assert/strict";
import { reviewCompleteOf } from "../src/headless/work-lean-pr.ts";
import { DIRECT_REVIEW_SKIP_LAND_ENV } from "../src/lean-direct-proof-review-switch.ts";
import { defaultConfig } from "../src/lean/config.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import type { LandDeps, MergeCall } from "../src/lean/land-deps.ts";
import { landOutcome } from "../src/lean/land.ts";
import { next } from "../src/lean/machine.ts";
import type { ReviewDeps } from "../src/lean/review-args.ts";
import { type Step, createRun } from "../src/lean/state.ts";
import type { MergeEvidence } from "../src/work-driver-merge-evidence.ts";
import { withEnv } from "./lib/env-scope.ts";
import { TEST_ONLY, gated } from "./lib/lean-direct-certificate-run-rig.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

async function route(skip: string): Promise<string> {
  const r = await direct(
    reviewer({}, "REVIEW: DONE"),
    {
      fetchIssueBody: async () => TEST_ONLY,
      loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
      prComment: async () => {},
    } as Partial<ReviewDeps>,
    () => {},
    (ctx) => {
      gated()(ctx);
      ctx.run.callerMerge = "allowed";
      const published = ctx.steps.find((s) => s.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
    },
    {
      PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP: skip,
      [DIRECT_REVIEW_SKIP_LAND_ENV]: "1",
      PI_ENSEMBLE_LEAN_DIRECT_LAND: "0",
    },
  );
  const outcome = r.outcome;
  assert(outcome !== undefined, "the review produced an outcome");
  const steps = [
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
      },
    },
    { key: "7:review:0", state: "review", startedAt: 3, outcome },
  ] as Step[];
  const run = createRun({
    issue: 7,
    version: "review-check",
    models: {},
    baseSha: r.baseSha,
    branch: "lean/issue-7",
  });
  run.state = "review";
  run.steps = steps;
  return withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" }, () => next(run, outcome).state);
}

try {
  assert.equal(
    await route("1"),
    "ci",
    "the existing direct-land opt-in must let an otherwise green skipped-review arm proceed",
  );
  assert.equal(
    await route("0"),
    "ci",
    "the ordinary review control reaches ci",
  );

  const ready: number[] = [];
  const comments: string[] = [];
  const merges: MergeCall[] = [];
  let captured: HandlerCtx | undefined;
  const skipped = await direct(
    reviewer({}, "REVIEW: DONE"),
    {
      fetchIssueBody: async () => TEST_ONLY,
      loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
      prComment: async (_repo, _number, text) => {
        comments.push(text);
      },
      readyPr: async (_repo, number) => {
        ready.push(number);
        const head = captured?.steps.find((s) => s.state === "direct")?.outcome?.directHead;
        assert(head !== undefined, "the ready call has the delivered head");
        return { head, draft: false };
      },
    } as Partial<ReviewDeps>,
    () => {},
    (ctx) => {
      captured = ctx;
      ctx.run.callerMerge = "allowed";
      gated()(ctx);
      const published = ctx.steps.find((s) => s.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
    },
    {
      PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP: "1",
      [DIRECT_REVIEW_SKIP_LAND_ENV]: "1",
      PI_ENSEMBLE_LEAN_DIRECT_LAND: "1",
    },
  );
  assert(captured !== undefined && skipped.outcome !== undefined, "the opted-in review answered");
  assert(ready.length === 1, "the explicit opt-in marks the PR ready before ci");
  assert(
    skipped.outcome.directCertificate?.causes.join() === "review-switched-off",
    "the opt-in does not erase the certificate's skip cause",
  );
  assert(
    comments.some(
      (text) =>
        text.includes("PI_ENSEMBLE_LEAN_DIRECT_LAND=1") &&
        text.includes(DIRECT_REVIEW_SKIP_LAND_ENV) &&
        text.includes("--merge allowed"),
    ),
    "the PR discloses the opt-in",
  );
  const review: Step = {
    key: "7:review:0",
    state: "review",
    startedAt: 3,
    outcome: skipped.outcome,
  };
  const ci: Step = {
    key: "7:ci:0",
    state: "ci",
    startedAt: 4,
    outcome: { kind: "green" },
  };
  const steps = [...captured.steps, review, ci];
  assert(reviewCompleteOf(steps) === false, "the skipped arm is not projected as a completed review");
  const evidence = {
    ok: true,
    failing: [],
    inconclusive: [],
    baseBranch: "main",
    crossRepository: false,
    headOid: skipped.head,
    mergeStateStatus: "CLEAN",
  } as MergeEvidence;
  const deps = {
    evidence: async () => evidence,
    openPr: async () => 42,
    paused: async () => ({ paused: false, why: "no pause" }),
    merge: async (_repo: string, call: MergeCall) => {
      merges.push(call);
    },
    stateAfter: async () => "MERGED",
    toDraft: async () => {},
    loadConfig: async () => ({ autoMerge: true }),
    judge: () => () => Promise.reject(new Error("no policy judge in this row")),
    changedPaths: async () => ({
      ok: true,
      paths: ["feature.ts"],
      mainline: "main",
    }),
    checkAuthor: async () => ({ ok: true }),
  } as unknown as LandDeps;
  const landed = await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" }, () =>
    landOutcome({ ...captured, run: { ...captured.run, steps }, steps }, deps),
  );
  assert(
    landed.kind === "merged",
    `the opted-in skipped head lands (${JSON.stringify(landed)})`,
  );
  assert(
    merges.length === 1 && merges[0]?.headOid === skipped.head,
    "the merge is pinned to the skipped arm's head",
  );
} finally {
  cleanupRoots();
}
