#!/usr/bin/env bun
/** The direct proof-review skip arm and its durable, host-visible identity. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildCapabilities } from "../src/headless/capabilities.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { proofCheckEnv } from "../src/lean-direct-proof-review-checks.ts";
import { verifyChildEnv } from "../src/work-driver-verify-cmd.ts";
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
import { leanGates } from "../src/headless/work-lean-gates.ts";
import { reviewCompleteOf } from "../src/headless/work-lean-pr.ts";
import type { Step } from "../src/lean/state.ts";
import { assertRunFile, createRun } from "../src/lean/state.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { next } from "../src/lean/machine.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import { BRANCH, cleanupRoots } from "./lib/lean-review-fixtures.ts";
import {
  resultFor,
  reviewSteps,
  runCase,
} from "./lib/lean-direct-proof-review-switch-fixture.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { LIVE_INPUTS } from "./lib/headless-live-inputs.ts";
import {
  REVIEW_SWITCH_MUTANT_CHILD_ENV,
  runReviewSwitchMutant,
} from "./lib/lean-direct-proof-review-switch-mutant.ts";

const { assert, failures } = makeAssert();
const docs = (file: string): string =>
  readFileSync(path.resolve(import.meta.dirname, "..", "..", "docs", file), "utf8");

{
  const row = docs("configuration.md")
    .split("\n")
    .find((line) => line.startsWith(`| \`${DIRECT_REVIEW_SKIP_ENV}\``));
  assert(row !== undefined, "docs/configuration.md has the review-skip row");
  assert(
    (row ?? "").includes("`1`") && (row ?? "").includes("ONLY off value"),
    "the row names 1 as the only off value",
  );
  assert((row ?? "").includes("Sources:"), "the row names its source files and tests");
  assert(docs("lean.md").includes(DIRECT_REVIEW_SKIP_ENV), "docs/lean.md names the switch");
  const input = HEADLESS_INPUTS.find((entry) => entry.name === DIRECT_REVIEW_SKIP_ENV);
  assert(input?.default === false, "the headless roster defaults to review-on");
  assert(
    buildCapabilities().inputs.some((entry) => entry.name === DIRECT_REVIEW_SKIP_ENV),
    "the headless capabilities listing names the switch",
  );
  const live = LIVE_INPUTS.find(([name]) => name === DIRECT_REVIEW_SKIP_ENV);
  assert(live !== undefined, "the live-inputs roster names the switch");
  if (live !== undefined)
    await withEnv({ [DIRECT_REVIEW_SKIP_ENV]: undefined }, async () => {
      assert(live[1]() === false, "the live reader's unset default is review-on");
    });
  const landingInput = HEADLESS_INPUTS.find((entry) => entry.name === DIRECT_REVIEW_SKIP_LAND_ENV);
  assert(landingInput?.default === false, "the separate landing opt-in defaults off");
  assert(
    buildCapabilities().inputs.some((entry) => entry.name === DIRECT_REVIEW_SKIP_LAND_ENV),
    "the capabilities listing names the separate landing opt-in",
  );
  const liveLanding = LIVE_INPUTS.find(([name]) => name === DIRECT_REVIEW_SKIP_LAND_ENV);
  assert(liveLanding !== undefined, "the live-inputs roster names the landing opt-in");
  if (liveLanding !== undefined)
    await withEnv({ [DIRECT_REVIEW_SKIP_LAND_ENV]: undefined }, async () => {
      assert(liveLanding[1]() === false, "the landing opt-in's unset default is off");
      assert(leanDirectReviewSkipLandingEnabled() === false, "the landing reader defaults off");
    });
}

await withEnv({ [DIRECT_REVIEW_SKIP_ENV]: undefined }, async () => {
  const cases: [string | undefined, boolean][] = [
    [undefined, true],
    ["0", true],
    ["", true],
    ["arbitrary", true],
    ["1", false],
  ];
  for (const [value, want] of cases) {
    await withEnv({ [DIRECT_REVIEW_SKIP_ENV]: value }, async () => {
      assert(
        leanDirectProofReviewEnabled() === want,
        `${DIRECT_REVIEW_SKIP_ENV}=${JSON.stringify(value)} reads ${String(want)}`,
      );
    });
  }
});

await withEnv(
  { [DIRECT_REVIEW_SKIP_ENV]: "1", [DIRECT_REVIEW_SKIP_LAND_ENV]: "1" },
  async () => {
    assert(
      !(DIRECT_REVIEW_SKIP_ENV in verifyChildEnv()),
      "project commands cannot inherit the switch",
    );
    assert(
      !(DIRECT_REVIEW_SKIP_LAND_ENV in verifyChildEnv()),
      "project commands cannot inherit the separate landing opt-in",
    );
    const check = proofCheckEnv();
    try {
      assert(!(DIRECT_REVIEW_SKIP_ENV in check.env), "proof checks cannot inherit the switch");
      assert(
        !(DIRECT_REVIEW_SKIP_LAND_ENV in check.env),
        "proof checks cannot inherit the separate landing opt-in",
      );
    } finally {
      check.dispose();
    }
  },
);

{
  const notes: string[] = [];
  const r = await runCase("1", {
    reviewNote: async (_repo, _pr, text) => {
      notes.push(text);
    },
  });
  assert(r.children === 0, "1 skips the reviewer dispatch");
  assert(r.leftovers.length === 0 && r.sameTree, "the skip opens no scratch tree or work");
  assert(r.outcome?.kind === "done", "the skipped review step is done");
  assert(
    notes.length === 1 &&
      notes[0]?.includes(`${DIRECT_REVIEW_SKIP_ENV}=1`) &&
      notes[0].includes("engine") &&
      notes[0].includes("child processes") &&
      notes[0].includes("PI_ENSEMBLE_LEAN_DIRECT_LAND=1") &&
      notes[0].includes(DIRECT_REVIEW_SKIP_LAND_ENV) &&
      notes[0].includes("--merge allowed"),
    "the draft PR disclosure names the arm, trust boundary and landing opt-in",
  );
  assert(
    r.outcome?.directReviewSwitchedOff?.name === DIRECT_REVIEW_SKIP_ENV &&
      r.outcome.directReviewSwitchedOff.value === "1",
    "the outcome records the variable and its value",
  );
  const rebuilt = buildOutcome(JSON.parse(JSON.stringify(r.outcome ?? {})), "review");
  assert(
    rebuilt.directReviewSwitchedOff?.value === "1" &&
      outcomeProblem({ ...(r.outcome ?? {}) }, "review") === undefined,
    "the arm identity survives the durable outcome loader",
  );
  const cert = r.outcome?.directCertificate;
  assert(
    cert?.schema === 8 && cert.review.switchedOff === true && cert.review.complete === false,
    "the certificate records a skipped, not completed, review",
  );
  assert(
    cert?.causes.join() === "review-switched-off",
    `the skip is the certificate's blocking cause (${cert?.causes.join()})`,
  );
  const steps = reviewSteps(r);
  const durable = {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: r.baseSha,
      branch: BRANCH,
    }),
    state: "handed-back" as const,
    steps: [
      ...steps,
      {
        key: "7:handback:0",
        state: "handback" as const,
        startedAt: 4,
        outcome: { kind: "done", posted: true, report: "handed back" },
      },
    ],
    result: { code: 10, reason: "handed back" },
  };
  const loadedDurable = assertRunFile(durable, "decided-review-arm");
  const loadedReview = loadedDurable.steps.find((step) => step.state === "review");
  assert(
    loadedReview?.outcome?.directReviewSwitchedOff?.value === "1" &&
      loadedReview?.outcome?.directCertificate?.review.switchedOff === true,
    "the durable run record keeps both the arm and its certificate",
  );
  assert(!reviewCompleteOf(steps), "the host does not call a skipped review complete");
  assert(leanGates(steps, (s) => s).review?.skipped === true, "the gate projection marks skipped");
  const result = resultFor(r, steps);
  assert(result.gates?.review?.skipped === true, "the result document marks the review skipped");
  const handback = neededFromLog(steps);
  assert(
    handback.includes(DIRECT_REVIEW_SKIP_ENV) && !handback.includes("review approved"),
    "the hand-back names the skip instead of approving it",
  );
  assert(
    result.prState === "draft" && result.cap === undefined && result.reviewComplete === undefined,
    "the ordinary skipped arm stays a draft handback, not a passed review",
  );
}

await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" }, async () => {
  const listed: string[] = [];
  const notes: string[] = [];
  const ready: number[] = [];
  const r = await runCase("1", {
    land: true,
    skipLanding: true,
    operatorDecision: true,
    readyPr: async (_repo, pr, note) => {
      ready.push(pr);
      listed.push(note);
      return undefined;
    },
    reviewNote: async (_repo, _pr, text) => {
      notes.push(text);
    },
  });
  if (r.outcome === undefined) throw new Error("the opted-in review has no outcome");
  assert(r.children === 0 && ready.length === 1, "the landing opt-in marks the skipped head ready");
  assert(
    listed.length === 1 && notes.length === 1 && notes[0]?.includes(`${DIRECT_REVIEW_SKIP_ENV}=1`),
    "the ready PR disclosure names the skipped arm",
  );
  assert(
    r.outcome.directReviewSkipLanding?.name === DIRECT_REVIEW_SKIP_LAND_ENV &&
      r.outcome.directReviewSkipLanding.value === "1" &&
      r.outcome.directReviewSkipLanding.operatorDecision === "allowed",
    "the outcome records the separate opt-in and operator decision",
  );
  assert(landableReviewHead(r.outcome) === r.head, "both explicit opt-ins override only the skip cause");
  const readySteps = reviewSteps(r).map((step) => {
    if (step.state === "publish" && step.outcome !== undefined)
      return { ...step, outcome: { ...step.outcome, draft: false } };
    if (step.state === "review" && step.outcome !== undefined)
      return {
        ...step,
        outcome: { ...step.outcome, prReadBack: { head: r.head, draft: false } },
      };
    return step;
  });
  assert(directLandRefusal(readySteps, r.head) === undefined, "the opted-in head passes land review");
  const result = resultFor(r, readySteps);
  assert(
    result.prState === "ready" &&
      result.cap === "review-incomplete" &&
      result.reviewComplete === false &&
      result.gates?.review?.skipped === true,
    "the opted-in projection is ready but never review-complete",
  );
  const ciStep: Step = {
    key: "7:ci:0",
    state: "ci",
    startedAt: 4,
    outcome: { kind: "green" },
  };
  const landingSteps = [...reviewSteps(r), ciStep];
  const landingRun = {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: r.baseSha,
      branch: BRANCH,
    }),
    state: "review" as const,
    steps: landingSteps,
  };
  assert(next(landingRun, r.outcome).state === "ci", "the opt-in routes an otherwise green skip to ci");
  assert(directLandEarned(landingSteps), "the opt-in plus green ci earns the skipped head");
  await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: undefined }, () => {
    assert(next(landingRun, r.outcome).state === "handback", "without the opt-in the skip hands back");
    assert(!directLandEarned(landingSteps), "green ci cannot bypass the missing opt-in");
  });
});

{
  const cases = [
    { label: "the generic landing switch alone", opts: { land: true } },
    { label: "the separate opt-in without a recorded decision", opts: { land: true, skipLanding: true } },
    { label: "the recorded decision without the separate opt-in", opts: { land: true, operatorDecision: true } },
  ] as const;
  for (const { label, opts } of cases) {
    let readyCalls = 0;
    const r = await runCase("1", {
      ...opts,
      readyPr: async () => {
        readyCalls++;
        return undefined;
      },
    });
    assert(readyCalls === 0, `${label} does not mark the skipped head ready`);
    assert(landableReviewHead(r.outcome) === undefined, `${label} cannot authorize landing`);
  }
}

{
  const resumed = await runCase(undefined, { recordedArm: true });
  assert(
    resumed.children === 0 && resumed.outcome?.directReviewSwitchedOff?.value === "1",
    "a recorded arm is reused without reading the environment again",
  );
}

{
  const retired = await runCase(undefined, {
    env: { PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: "0" },
  });
  assert(retired.children === 1, "the retired proof-review variable does not skip the review");
}

for (const value of [undefined, "0", "", "arbitrary"] as const) {
  const r = await runCase(value);
  assert(r.children === 1, `${JSON.stringify(value)} runs the reviewer`);
  assert(
    r.outcome?.directReviewSwitchedOff === undefined &&
      r.outcome.directCertificate?.review.switchedOff === false,
    `${JSON.stringify(value)} is not recorded as a skipped arm`,
  );
}

if (process.env[REVIEW_SWITCH_MUTANT_CHILD_ENV] !== "1") {
  const mutant = runReviewSwitchMutant();
  assert(
    mutant.error === undefined && mutant.status !== 0,
    `the real switch test fails on a reader that ignores the switch (status ${String(mutant.status)}${mutant.error === undefined ? "" : `; ${mutant.error}`})`,
  );
  assert(
    mutant.output.includes("1 skips the reviewer dispatch"),
    "the mutant evidence names the skip row that failed",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-switch");
