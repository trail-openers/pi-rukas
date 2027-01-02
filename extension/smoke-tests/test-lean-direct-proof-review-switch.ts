#!/usr/bin/env bun
/** The direct proof-review measurement arm: reader, durable identity, projections and landing. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildChildForgeEnv } from "../src/child-forge-env.ts";
import { buildCapabilities } from "../src/headless/capabilities.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { reviewCompleteOf } from "../src/headless/work-lean-pr.ts";
import { lowerCallerMerge } from "../src/lean-caller-merge.ts";
import { proofCheckEnv } from "../src/lean-direct-proof-review-checks.ts";
import {
  DIRECT_REVIEW_SKIP_ENV,
  DIRECT_REVIEW_SKIP_LAND_ENV,
  leanDirectProofReviewEnabled,
  leanDirectReviewSkipLandingEnabled,
} from "../src/lean-direct-proof-review-switch.ts";
import {
  directLandEarned,
  directLandRefusal,
  landableReviewHead,
} from "../src/lean-direct-land.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import { next } from "../src/lean/machine.ts";
import type { ReviewDeps } from "../src/lean/review-args.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { type LeanRun, type Step, assertRunFile, createRun } from "../src/lean/state.ts";
import { verifyChildEnv } from "../src/work-driver-verify-cmd.ts";
import { withEnv } from "./lib/env-scope.ts";
import { LIVE_INPUTS } from "./lib/headless-live-inputs.ts";
import { TEST_ONLY, gated } from "./lib/lean-direct-certificate-run-rig.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { BRANCH, cleanupRoots } from "./lib/lean-review-fixtures.ts";
import {
  REVIEW_SWITCH_MUTANT_CHILD_ENV,
  runReviewSwitchMutant,
} from "./lib/lean-direct-proof-review-switch-mutant.ts";

interface CaseOpts {
  land?: boolean;
  skipLanding?: boolean;
  operatorDecision?: boolean;
  callerMerge?: "allowed" | "never";
  recordedArm?: boolean;
  recordedLanding?: boolean;
  readyPr?: ReviewDeps["readyPr"];
  reviewNote?: NonNullable<ReviewDeps["reviewNote"]>;
  omitReviewNote?: boolean;
  omitTicketReview?: boolean;
  env?: Record<string, string | undefined>;
}

const runCase = (value: string | undefined, opts: CaseOpts = {}) =>
  direct(
    reviewer({}, "REVIEW: DONE"),
    {
      fetchIssueBody: async () => TEST_ONLY,
      loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
      ...(opts.readyPr === undefined ? {} : { readyPr: opts.readyPr }),
      ...(opts.omitReviewNote === true ? {} : { reviewNote: opts.reviewNote ?? (async () => {}) }),
    },
    () => {},
    (ctx) => {
      gated()(ctx);
      if (opts.omitTicketReview === true) {
        const directOutcome = ctx.steps.find((step) => step.state === "direct")?.outcome;
        if (directOutcome !== undefined) Reflect.deleteProperty(directOutcome, "ticketReview");
      }
      if (opts.operatorDecision === true || opts.callerMerge !== undefined)
        ctx.run.callerMerge = opts.callerMerge ?? "allowed";
      const published = ctx.steps.find((step) => step.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
      if (opts.recordedArm === true)
        ctx.steps.push({
          key: ctx.stepKey,
          state: "review",
          startedAt: 3,
          progress: {
            directReviewSwitchedOff: { name: DIRECT_REVIEW_SKIP_ENV, value: "1" },
            ...(opts.recordedLanding === true
              ? {
                  directReviewSkipLanding: {
                    name: DIRECT_REVIEW_SKIP_LAND_ENV,
                    value: "1" as const,
                    operatorDecision: "allowed" as const,
                  },
                }
              : {}),
          },
        });
    },
    {
      ...opts.env,
      [DIRECT_REVIEW_SKIP_ENV]: value,
      [DIRECT_REVIEW_SKIP_LAND_ENV]: opts.skipLanding === true ? "1" : undefined,
      PI_ENSEMBLE_LEAN_DIRECT_LAND: opts.land === true ? "1" : undefined,
      PI_ENSEMBLE_LEAN_DIRECT_CERTIFY: undefined,
    },
  );

type Row = Awaited<ReturnType<typeof runCase>>;
const stepsFor = (r: Row): Step[] => {
  assert(r.outcome !== undefined, "the review produced an outcome");
  return [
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
};

const resultFor = (r: Row, steps: Step[], callerMerge?: "allowed" | "never") => {
  const run: LeanRun = {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: r.baseSha,
      branch: BRANCH,
      ...(callerMerge === undefined ? {} : { callerMerge }),
    }),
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

try {
  const docs = (file: string): string =>
    readFileSync(path.resolve(import.meta.dirname, "..", "..", "docs", file), "utf8");
  const row = docs("configuration.md")
    .split("\n")
    .find((line) => line.startsWith(`| \`${DIRECT_REVIEW_SKIP_ENV}\``));
  assert(row !== undefined, "configuration.md has the review-skip row");
  assert(row.includes("`1`") && row.includes("Sources:") && row.includes("CHECK_ENV_ALLOW"),
    "the row names the only skip value, sources and child allow-list");
  assert(docs("lean.md").includes(DIRECT_REVIEW_SKIP_ENV), "lean.md names the switch");
  assert(HEADLESS_INPUTS.find((entry) => entry.name === DIRECT_REVIEW_SKIP_ENV)?.default === false,
    "the capabilities input defaults to review-on");
  assert(buildCapabilities().inputs.some((entry) => entry.name === DIRECT_REVIEW_SKIP_ENV),
    "--capabilities names the switch");
  assert(LIVE_INPUTS.some(([name]) => name === DIRECT_REVIEW_SKIP_ENV),
    "the live-inputs roster names the switch");
  assert(HEADLESS_INPUTS.find((entry) => entry.name === DIRECT_REVIEW_SKIP_LAND_ENV)?.default === false,
    "the separate landing opt-in defaults off");
  await withEnv({ [DIRECT_REVIEW_SKIP_ENV]: undefined }, async () => {
    assert(leanDirectProofReviewEnabled(), "unset runs the review");
    assert(leanDirectReviewSkipLandingEnabled() === false, "the landing opt-in defaults off");
  });
  for (const [value, want] of [
    [undefined, true],
    ["0", true],
    ["", true],
    ["arbitrary", true],
    ["1", false],
  ] as [string | undefined, boolean][]) {
    await withEnv({ [DIRECT_REVIEW_SKIP_ENV]: value }, async () => {
      assert(leanDirectProofReviewEnabled() === want,
        `${DIRECT_REVIEW_SKIP_ENV}=${JSON.stringify(value)} reads ${String(want)}`);
    });
  }

  await withEnv(
    { [DIRECT_REVIEW_SKIP_ENV]: "1", [DIRECT_REVIEW_SKIP_LAND_ENV]: "1" },
    async () => {
      const childEnv = verifyChildEnv();
      assert(!(DIRECT_REVIEW_SKIP_ENV in childEnv), "project commands cannot inherit the switch");
      assert(!(DIRECT_REVIEW_SKIP_LAND_ENV in childEnv), "project commands cannot inherit the opt-in");
      const check = proofCheckEnv();
      try {
        assert(!(DIRECT_REVIEW_SKIP_ENV in check.env), "proof checks cannot inherit the switch");
        assert(!(DIRECT_REVIEW_SKIP_LAND_ENV in check.env), "proof checks cannot inherit the opt-in");
      } finally {
        check.dispose();
      }
      for (const role of ["developer", "ops", "explore"]) {
        const child = buildChildForgeEnv(
          { [DIRECT_REVIEW_SKIP_ENV]: "1", [DIRECT_REVIEW_SKIP_LAND_ENV]: "1", PATH: "/usr/bin" },
          role,
          "",
        );
        assert(!(DIRECT_REVIEW_SKIP_ENV in child), `${role} children cannot inherit the switch`);
        assert(!(DIRECT_REVIEW_SKIP_LAND_ENV in child), `${role} children cannot inherit the opt-in`);
      }
    },
  );

  const notes: string[] = [];
  const skipped = await runCase("1", {
    reviewNote: async (_repo, _pr, text) => {
      notes.push(text);
    },
  });
  assert(skipped.children === 0, "1 skips the reviewer dispatch");
  assert(skipped.leftovers.length === 0 && skipped.sameTree && skipped.sameHead,
    "the skip opens no scratch tree and leaves the branch alone");
  assert(skipped.outcome?.kind === "done", "the skipped review step is done");
  assert(skipped.outcome.directReviewSwitchedOff?.name === DIRECT_REVIEW_SKIP_ENV &&
    skipped.outcome.directReviewSwitchedOff.value === "1",
  "the outcome records the variable and its value");
  assert(notes.length === 1 && notes[0]?.includes(`${DIRECT_REVIEW_SKIP_ENV}=1`) &&
    notes[0].includes("engine") && notes[0].includes("child") &&
    notes[0].includes(DIRECT_REVIEW_SKIP_LAND_ENV) && notes[0].includes("--merge allowed") &&
    notes[0].includes("no reviewer judged the head"),
  "the PR disclosure names the arm, trust boundary and landing requirements");
  const cert = skipped.outcome.directCertificate;
  assert(cert?.schema === 8 && cert.review.switchedOff === true && cert.review.complete === true,
    "the certificate records a done step whose review was switched off, not an incomplete one");
  assert(cert.causes.join() === "review-switched-off", "the skip is the sole certificate cause");
  assert(outcomeProblem(skipped.outcome, "review") === undefined,
    "the outcome validator accepts the recorded arm");
  assert(outcomeProblem({ ...skipped.outcome, directCertificate: undefined }, "review") !== undefined,
    "an arm cannot be paired with a clean or missing certificate");
  assert(outcomeProblem({
    kind: "done",
    directCertificate: { ...cert, review: { ...cert?.review, switchedOff: true } },
  }, "review") !== undefined, "a switched-off certificate requires the arm identity");
  assert(outcomeProblem({
    ...skipped.outcome,
    directCertificate: { ...cert, review: { ...cert?.review, switchedOff: "true" } },
  }, "review") !== undefined, "a malformed switched-off marker is refused");
  const rebuilt = buildOutcome(JSON.parse(JSON.stringify(skipped.outcome)), "review");
  assert(rebuilt.directReviewSwitchedOff?.value === "1" &&
    JSON.stringify(rebuilt.directCertificate) === JSON.stringify(cert),
  "the durable outcome loader keeps the arm and certificate");

  const steps = stepsFor(skipped);
  const durable = {
    ...createRun({ issue: 7, version: "test", models: {}, baseSha: skipped.baseSha, branch: BRANCH }),
    state: "handed-back" as const,
    steps,
  };
  const loadedDurable = assertRunFile(durable, "switch-row");
  assert(loadedDurable.steps[2]?.outcome?.directReviewSwitchedOff?.value === "1" &&
    loadedDurable.steps[2]?.outcome?.directCertificate?.review.switchedOff === true,
  "the durable run record keeps the arm and certificate");
  assert.throws(() => assertRunFile({
    ...durable,
    steps: steps.map((step) => step.state === "review"
      ? { ...step, outcome: { kind: "error", message: "failed" }, progress: { directReviewSwitchedOff: { name: DIRECT_REVIEW_SKIP_ENV, value: "1" } } }
      : step),
  }, "dropped-error-arm"), /decided outcome/,
  "a saved arm cannot disappear from a decided error outcome");
  assert(!reviewCompleteOf(steps), "the host does not call a skipped review complete");
  const result = resultFor(skipped, steps);
  assert(result.gates?.review?.skipped === true, "the result document marks the review skipped");
  assert(result.prState === "draft" && result.cap === undefined,
    "the ordinary skipped arm stays a draft handback");
  const handback = neededFromLog(steps);
  assert(handback.includes(DIRECT_REVIEW_SKIP_ENV) && !handback.includes("review approved"),
    "the hand-back names the skip instead of approving it");
  const skippedRun = createRun({ issue: 7, version: "test", models: {}, baseSha: skipped.baseSha, branch: BRANCH });
  skippedRun.state = "review";
  skippedRun.steps = steps;
  assert(next(skippedRun, skipped.outcome).state === "handback",
    "an ordinary skipped arm ends as a handback");
  const errored = steps.map((step) => step.state === "review"
    ? { ...step, outcome: { kind: "error", message: "failed", directReviewSwitchedOff: skipped.outcome.directReviewSwitchedOff } }
    : step);
  assert(neededFromLog(errored).includes(DIRECT_REVIEW_SKIP_ENV),
    "an error after a recorded skip still discloses the arm");

  for (const value of [undefined, "0", "", "arbitrary"] as const) {
    const ordinary = await runCase(value);
    assert(ordinary.children === 1, `${JSON.stringify(value)} runs the reviewer`);
    assert(ordinary.outcome?.directReviewSwitchedOff === undefined &&
      ordinary.outcome.directCertificate?.review.switchedOff === false,
    `${JSON.stringify(value)} is not recorded as a skipped arm`);
  }
  const retired = await runCase(undefined, {
    env: { PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: "0" },
  });
  assert(retired.children === 1, "the retired proof-review variable does not skip the review");

  let ready = 0;
  const opted = await runCase("1", {
    land: true,
    skipLanding: true,
    operatorDecision: true,
    readyPr: async () => {
      ready++;
      return undefined;
    },
  });
  assert(ready === 1 && opted.children === 0, "the explicit opt-ins mark the skipped head ready");
  assert(opted.outcome?.directReviewSkipLanding?.operatorDecision === "allowed" &&
    opted.outcome.directReviewSkipLanding.name === DIRECT_REVIEW_SKIP_LAND_ENV,
  "the outcome records the separate opt-in and operator decision");
  await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" }, async () => {
    assert(landableReviewHead(opted.outcome) === opted.head,
      "both explicit opt-ins override only the skip cause");
    const optedSteps = stepsFor(opted);
    assert(directLandRefusal(optedSteps, opted.head) === undefined,
      "the opted-in head passes land review");
    const readySteps = optedSteps.map((step) => {
      if (step.state === "publish" && step.outcome !== undefined)
        return { ...step, outcome: { ...step.outcome, draft: false } };
      if (step.state === "review" && step.outcome !== undefined)
        return {
          ...step,
          outcome: { ...step.outcome, prReadBack: { head: opted.head, draft: false } },
        };
      return step;
    });
    const readyResult = resultFor(opted, readySteps, "allowed");
    assert(readyResult.prState === "ready" && readyResult.cap === "awaiting-human-merge" &&
      readyResult.reviewComplete === false && readyResult.gates?.review?.skipped === true,
    "the opted-in projection awaits a human without calling the skipped review complete or incomplete");
    assert(readyResult.gates?.handback.verified === false,
      "a skipped review is never projected as a verified head");
    await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: undefined }, async () => {
      const off = resultFor(opted, readySteps, "allowed");
      assert(off.prState === "ready" && off.cap === "awaiting-human-merge" &&
        off.gates?.handback.verified === false,
      "the recorded projection does not re-read the landing switch");
    });
    const revokedResult = resultFor(opted, readySteps, "never");
    assert(revokedResult.prState === "draft" && revokedResult.cap === undefined,
      "a revoked operator decision cannot project a skipped head as ready");
    const undecidedResult = resultFor(opted, readySteps);
    assert(undecidedResult.prState === "draft" && undecidedResult.cap === undefined,
      "a skipped head needs a recorded operator decision before it can project ready");
    const ci: Step = { key: "7:ci:0", state: "ci", startedAt: 4, outcome: { kind: "green" } };
    assert(directLandEarned([...optedSteps, ci]), "the opted-in head lands after green CI");
    const run = createRun({ issue: 7, version: "test", models: {}, baseSha: opted.baseSha, branch: BRANCH });
    run.state = "review";
    run.steps = optedSteps;
    assert(next(run, opted.outcome).state === "ci", "the opt-in routes an otherwise green skip to ci");
  });

  for (const opts of [
    { land: true },
    { land: true, skipLanding: true },
    { land: true, operatorDecision: true },
  ] as CaseOpts[]) {
    let calls = 0;
    const blocked = await runCase("1", {
      ...opts,
      readyPr: async () => {
        calls++;
        return undefined;
      },
    });
    assert(calls === 0 && landableReviewHead(blocked.outcome) === undefined,
      "a partial opt-in cannot authorize a skipped head");
  }

  assert.throws(
    () => assertRunFile({
      ...createRun({ issue: 7, version: "test", models: {}, baseSha: opted.baseSha, branch: BRANCH }),
      state: "review",
      steps: stepsFor(opted),
    }, "missing-operator-decision"),
    /callerMerge allowed/,
    "a landing record without the run's recorded decision is refused",
  );
  const allowed = assertRunFile({
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: opted.baseSha,
      branch: BRANCH,
      callerMerge: "allowed",
    }),
    state: "review",
    steps: stepsFor(opted),
  }, "recorded-operator-decision");
  const revoked = lowerCallerMerge(allowed, "never", () => {});
  assert(revoked.callerMerge === "never" &&
    assertRunFile(revoked, "revoked-operator-decision").steps[2]?.outcome?.directReviewSkipLanding?.operatorDecision === "allowed",
  "a later merge revocation keeps the historical landing decision readable");
  assert.throws(
    () => assertRunFile({ ...revoked, state: "landed", result: { code: 0, reason: "merged" } }, "revoked-landed"),
    /callerMerge allowed/,
    "a landed skipped arm cannot claim a merge after the grant was revoked",
  );

  let revokedReady = 0;
  const revokedReview = await runCase("1", {
    land: true,
    recordedArm: true,
    recordedLanding: true,
    callerMerge: "never",
    readyPr: async () => {
      revokedReady++;
      return undefined;
    },
  });
  assert(revokedReady === 0 && revokedReview.children === 0,
    "a resumed revocation cannot mark a recorded skipped arm ready");

  let incompleteReady = 0;
  const incomplete = await runCase("1", {
    land: true,
    skipLanding: true,
    operatorDecision: true,
    omitTicketReview: true,
    readyPr: async () => {
      incompleteReady++;
      return undefined;
    },
  });
  assert(incompleteReady === 0 && incomplete.outcome?.directCertificate?.causes.includes("review-incomplete") === true,
    "the independent ticket-review gate still blocks an opted-in skip");
  assert(outcomeProblem(incomplete.outcome ?? {}, "review") === undefined &&
    JSON.stringify(buildOutcome(incomplete.outcome ?? {}, "review").directCertificate) ===
      JSON.stringify(incomplete.outcome.directCertificate),
  "the incomplete skipped certificate survives the durable loader");

  const failedDisclosure = await runCase("1", {
    reviewNote: async () => {
      throw new Error("forge unavailable");
    },
  });
  assert(failedDisclosure.threw !== undefined && failedDisclosure.outcome === undefined,
    "a failed skipped-review PR disclosure is not silent");
  const missingDisclosure = await runCase("1", { omitReviewNote: true });
  assert(missingDisclosure.threw !== undefined && missingDisclosure.outcome === undefined,
    "a missing PR disclosure seam fails closed");

  const resumed = await runCase(undefined, { recordedArm: true });
  assert(resumed.children === 0 && resumed.outcome?.directReviewSwitchedOff?.value === "1",
    "a recorded arm is reused without reading the environment again");

  if (process.env[REVIEW_SWITCH_MUTANT_CHILD_ENV] !== "1") {
    const mutant = runReviewSwitchMutant();
    assert(mutant.error === undefined && mutant.status !== 0,
      `the real switch test fails on preparation that ignores the switch (${String(mutant.status)})`);
    assert(mutant.output.includes("1 skips the reviewer dispatch"),
      "the mutant evidence names the skip row that failed");
  }
} finally {
  cleanupRoots();
}

console.log("✓ test-lean-direct-proof-review-switch");
