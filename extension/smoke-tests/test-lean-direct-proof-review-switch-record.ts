#!/usr/bin/env bun
/** Durable-record and fail-closed rows for the direct proof-review switch. */
import { buildChildForgeEnv } from "../src/child-forge-env.ts";
import { preChildReads } from "../src/lean-direct-adopt-gate.ts";
import { defaultConfig } from "../src/lean/config.ts";
import {
  certifiedHead,
  directLandRefusal,
  landableReviewHead,
} from "../src/lean-direct-land.ts";
import {
  DIRECT_REVIEW_SKIP_ENV,
  DIRECT_REVIEW_SKIP_LAND_ENV,
} from "../src/lean-direct-proof-review-switch.ts";
import { assertRunFile, createRun } from "../src/lean/state.ts";
import {
  buildOutcome,
  mergeOutcomeProgress,
  outcomeProblem,
} from "../src/lean/state-outcome.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  reviewSteps,
  runCase,
} from "./lib/lean-direct-proof-review-switch-fixture.ts";
import {
  BRANCH,
  cleanupRoots,
  ctxFor,
  depsWith,
} from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

{
  const child = buildChildForgeEnv(
    {
      [DIRECT_REVIEW_SKIP_ENV]: "1",
      [DIRECT_REVIEW_SKIP_LAND_ENV]: "1",
      PATH: "/usr/bin",
    },
    "developer",
    "",
  );
  assert(!(DIRECT_REVIEW_SKIP_ENV in child), "helper children cannot inherit the review arm");
  assert(
    !(DIRECT_REVIEW_SKIP_LAND_ENV in child),
    "helper children cannot inherit the separate landing opt-in",
  );
}

{
  const skipped = await runCase("1");
  if (skipped.outcome === undefined) throw new Error("the skip row has no outcome");
  const forged = {
    ...skipped.outcome,
    directCertificate: {
      ...skipped.outcome.directCertificate,
      causes: [],
      review: {
        ...skipped.outcome.directCertificate?.review,
        switchedOff: false,
        complete: true,
      },
    },
  };
  await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" }, () => {
    assert(certifiedHead(forged) === undefined, "a recorded skip cannot use a clean certificate");
    const steps = reviewSteps(skipped).map((step) =>
      step.state === "review" && step.outcome !== undefined
        ? { ...step, outcome: forged }
        : step,
    );
    assert(
      directLandRefusal(steps, skipped.head) !== undefined,
      "the landing refusal reads the recorded skip rather than a forged clean certificate",
    );
    if (skipped.outcome?.directCertificate === undefined) throw new Error("missing certificate");
    const withOtherCause = {
      ...skipped.outcome,
      directCertificate: {
        ...skipped.outcome.directCertificate,
        causes: ["review-switched-off", "gate-red"],
      },
    };
    assert(
      landableReviewHead(withOtherCause) === undefined,
      "the opt-in cannot override any cause besides the skip",
    );
  });
}

{
  const skipped = await runCase("1");
  const cert = skipped.outcome?.directCertificate;
  if (cert === undefined) throw new Error("the skip row has no certificate");
  const malformed = {
    kind: "done",
    directCertificate: {
      ...cert,
      review: { ...cert.review, switchedOff: "true" },
    },
  };
  assert(
    outcomeProblem(malformed, "review") !== undefined,
    "a malformed switched-off marker is refused instead of erased",
  );
  let refused = false;
  try {
    buildOutcome(malformed, "review");
  } catch {
    refused = true;
  }
  assert(refused, "the outcome rebuilder fails closed on the malformed skip marker");
}

{
  const failed = await runCase("1", {
    reviewNote: async () => {
      throw new Error("forge unavailable");
    },
  });
  assert(failed.threw !== undefined, "a failed skipped-review PR disclosure is not silent");
  const missing = await runCase("1", { omitReviewNote: true });
  assert(missing.threw !== undefined, "a missing PR disclosure seam fails closed");
}

{
  const pending = createRun({
    issue: 7,
    version: "test",
    models: {},
    baseSha: "a".repeat(40),
    branch: BRANCH,
  });
  pending.state = "review";
  pending.steps = [
    {
      key: "7:review:0",
      state: "review",
      startedAt: 1,
      progress: { directReviewSwitchedOff: { name: DIRECT_REVIEW_SKIP_ENV, value: "1" } },
    },
  ];
  const loaded = assertRunFile(pending, "pending-review-arm");
  assert(
    loaded.steps[0]?.progress?.directReviewSwitchedOff?.value === "1",
    "the durable loader keeps a pending review's arm",
  );
  const arm = { name: DIRECT_REVIEW_SKIP_ENV, value: "1" } as const;
  const merged = mergeOutcomeProgress(
    { directReviewSwitchedOff: arm },
    { kind: "error", message: "forge unavailable" },
  );
  const errored = buildOutcome(merged, "review");
  assert(errored.kind === "error", "an infrastructure failure is not a skipped-review verdict");
  assert(
    errored.directReviewSwitchedOff?.value === "1",
    "an error keeps the fixed measurement arm for a resume",
  );
  assert(
    outcomeProblem(merged, "review") === undefined,
    "the durable validator keeps the arm on an error outcome",
  );
  const loadedError = assertRunFile(
    {
      ...pending,
      steps: [
        { key: "7:review:0", state: "review", startedAt: 1, outcome: merged },
      ],
    },
    "error-review-arm",
  );
  assert(
    loadedError.steps[0]?.outcome?.directReviewSwitchedOff?.value === "1",
    "the durable run loader retains the arm after a failed review",
  );
}

{
  const ctx = ctxFor("/tmp", "a".repeat(40), BRANCH);
  ctx.steps.push({
    key: "7:ready:0",
    state: "ready",
    startedAt: 1,
    outcome: { kind: "adopted", adoptedHead: "a".repeat(40) },
  });
  let gateReads = 0;
  const deps = depsWith({
    exec: async () => {
      gateReads++;
      throw new Error("the adopted gate must not run on a skip");
    },
    loadConfig: async () => defaultConfig(),
    fetchIssueBody: async () => "body",
  });
  const read = await preChildReads(ctx, deps, ctx.run.baseSha, false);
  assert(read.gateRun === undefined && gateReads === 0, "an adopted skip runs no adoption checks");
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-switch-record");
