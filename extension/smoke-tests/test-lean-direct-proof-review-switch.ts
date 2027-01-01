#!/usr/bin/env bun
/** The direct proof review's skip arm: one engine-environment reader, a durable arm record,
 *  and a fail-closed projection. The old retired lever name is deliberately not revived. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildChildForgeEnv } from "../src/child-forge-env.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { buildCapabilities } from "../src/headless/capabilities.ts";
import { leanResultDocument } from "../src/headless/work-lean-result.ts";
import { gateClearedPublishedHead, reviewCompleteOf } from "../src/headless/work-lean-pr.ts";
import { certifiedHead, directLandEarned } from "../src/lean-direct-land.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { preChildReads } from "../src/lean-direct-adopt-gate.ts";
import { proofCheckEnv } from "../src/lean-direct-proof-review-checks.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import { next } from "../src/lean/machine.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { createRun, type LeanRun, type Step } from "../src/lean/state.ts";
import type { ReviewDeps } from "../src/lean/review-args.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { TEST_ONLY, gated } from "./lib/lean-direct-certificate-run-rig.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, ctxFor, depsWith } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const SWITCH = "PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP";
const RETIRED = "PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW";
const ARM = { name: SWITCH, value: "1" };

async function row(value: string | undefined) {
  const comments: string[] = [];
  const over = {
    fetchIssueBody: async () => TEST_ONLY,
    loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
    prComment: async (_repo: string, _number: number, text: string) => {
      comments.push(text);
    },
  } as Partial<ReviewDeps>;
  const r = await direct(
    reviewer({}, "REVIEW: DONE"),
    over,
    () => {},
    (ctx) => {
      gated()(ctx);
      const published = ctx.steps.find((s) => s.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
    },
    { [SWITCH]: value, PI_ENSEMBLE_LEAN_DIRECT_LAND: "0" },
  );
  return { r, comments };
}

// The reader's truth table is also the dispatch counter: only the new literal 1 skips.
for (const [value, children] of [
  [undefined, 1],
  ["0", 1],
  ["", 1],
  ["arbitrary", 1],
  ["1", 0],
] as [string | undefined, number][]) {
  const { r } = await row(value);
  assert(
    r.children === children,
    `${SWITCH}=${JSON.stringify(value)} dispatches ${String(children)} reviewer child(ren), got ${String(r.children)}`,
  );
  if (children === 0) {
    assert(
      r.outcome?.kind === "done" &&
        JSON.stringify(r.outcome.directReviewSwitchedOff) === JSON.stringify(ARM) &&
        r.briefs.length === 0 &&
        r.leftovers.length === 0,
      "the skip is a done record with the arm identity and no scratch tree",
    );
  } else {
    assert(
      r.outcome?.kind === "done" && r.outcome.directReviewSwitchedOff === undefined,
      `${SWITCH}=${JSON.stringify(value)} runs the ordinary review`,
    );
  }
}

// The retired name has no effect, and the new name is discoverable in both live inventories.
{
  const { r } = await row(undefined);
  assert(r.children === 1, "the control row runs the review");
  const old = await direct(
    reviewer({}, "REVIEW: DONE"),
    { fetchIssueBody: async () => TEST_ONLY, loadConfig: async () => defaultConfig() },
    () => {},
    gated(),
    { [RETIRED]: "1", PI_ENSEMBLE_LEAN_DIRECT_LAND: "0" },
  );
  assert(old.children === 1, "the retired lever name does not skip the review");
  const input = HEADLESS_INPUTS.find((i) => i.name === SWITCH);
  assert(input?.default === false, "the capabilities input defaults to review-on");
  assert(
    buildCapabilities().inputs.some((i) => i.name === SWITCH),
    "--capabilities names the new switch",
  );
  const docs = readFileSync(path.resolve(import.meta.dirname, "..", "..", "docs", "configuration.md"), "utf8");
  const lean = readFileSync(path.resolve(import.meta.dirname, "..", "..", "docs", "lean.md"), "utf8");
  const docRow = docs.split("\n").find((l) => l.startsWith(`| \`${SWITCH}\``));
  assert(
    docRow?.includes("Sources:") && docRow.includes("`1`") && docRow.includes("engine"),
    "the configuration row names the off value, Sources and the engine environment",
  );
  assert(lean.includes(SWITCH), "docs/lean.md names the switch");
  await withEnv({ [SWITCH]: "1" }, () => {
    const check = proofCheckEnv();
    assert(check.env[SWITCH] === undefined, "proof checks cannot inherit the review arm");
    check.dispose();
    const child = buildChildForgeEnv({ [SWITCH]: "1", PATH: "/usr/bin" }, "developer", "");
    assert(child[SWITCH] === undefined, "the shared child-env strip removes the review arm");
  });
}

// A clean gate still carries only the switched-off cause; it is never a passed review.
const { r, comments } = await row("1");
assert(r.children === 0 && r.sameHead && r.sameTree, "the skip leaves the branch and worktree alone");
const certificate = r.outcome?.directCertificate;
assert(
  certificate?.schema === 8 &&
    certificate.review.switchedOff === true &&
    certificate.review.complete === false &&
    certificate.causes.join() === "review-switched-off",
  `the certificate names the skip without review-incomplete (${JSON.stringify(certificate)})`,
);
assert(certifiedHead(r.outcome) === undefined, "a skipped review cannot certify a landing head");
assert(
  comments.length === 1 &&
    comments[0]?.includes(SWITCH) &&
    comments[0].includes("engine") &&
    comments[0].includes("child"),
  "the PR comment discloses the arm and which processes may set it",
);

const loaded = buildOutcome(JSON.parse(JSON.stringify(r.outcome)), "review");
assert(
  JSON.stringify(loaded.directReviewSwitchedOff) === JSON.stringify(ARM) &&
    JSON.stringify(loaded.directCertificate) === JSON.stringify(certificate),
  "the run record rebuild keeps the arm identity and certificate",
);
assert(
  outcomeProblem(
    { ...r.outcome, directReviewSwitchedOff: { value: "1", name: SWITCH } },
    "review",
  ) === undefined &&
    outcomeProblem(
      { ...r.outcome, directReviewSwitchedOff: { name: "other", value: "1" } },
      "review",
    ) !== undefined &&
    outcomeProblem(
      { ...r.outcome, kind: "error", directReviewSwitchedOff: ARM },
      "review",
    ) !== undefined,
  "the outcome validator accepts the recorded arm and rejects a forged one",
);
assert(
  buildOutcome({ kind: "error", directReviewSwitchedOff: ARM }, "review")
    .directReviewSwitchedOff === undefined,
  "an error outcome cannot carry a skipped-review arm",
);

const run = createRun({
  issue: 7,
  version: "test",
  models: {},
  baseSha: r.baseSha,
  branch: "lean/issue-7",
});
run.state = "handed-back";
run.counters.reviewDone = true;
run.steps = [
  {
    key: "7:direct:0",
    state: "direct",
    startedAt: 1,
    outcome: {
      kind: "delivered",
      directHead: r.head,
      directVerify: {
        verdict: "green",
        verifiedHead: r.head,
        reason: "green",
        roster: { total: 3, failed: 0, baseVersionRed: 0, editedFiles: [] },
      },
    },
  },
  {
    key: "7:publish:0",
    state: "publish",
    startedAt: 2,
    outcome: { kind: "ok", publishedHead: r.head, prUrl: "https://github.com/o/r/pull/42" },
  },
  { key: "7:review:0", state: "review", startedAt: 3, outcome: r.outcome },
  {
    key: "7:handback:0",
    state: "handback",
    startedAt: 4,
    outcome: { kind: "done", posted: true },
  },
] as Step[];
const result = leanResultDocument(run, 10, r.repoRoot).doc as {
  issues: {
    gates?: { review?: { skipped?: boolean } };
    reviewComplete?: boolean;
    prState?: "ready" | "draft" | "none";
    cap?: string;
  }[];
};
assert(
  result.issues[0]?.gates?.review?.skipped === true && reviewCompleteOf(run.steps) === false,
  "the result document marks the review skipped, never complete",
);
assert(
  !gateClearedPublishedHead(run.steps, r.head),
  "a direct gate green cannot make a skipped review clear the published head",
);
assert(
  result.issues[0]?.prState === "draft" && result.issues[0]?.cap === undefined,
  "the skipped arm stays a draft handback with no awaiting-merge cap",
);
const handback = neededFromLog(run.steps);
assert(
  handback.includes(SWITCH) && !handback.includes("review approved"),
  "the handback names the skip instead of approving it",
);
const reviewSteps = run.steps.slice(0, 3);
await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" }, async () => {
  const routed = next(
    { ...run, state: "review", steps: reviewSteps },
    r.outcome as NonNullable<LeanRun["steps"][number]["outcome"]>,
  );
  assert(routed.state === "handback", "direct landing on still hands a skipped review back");
  const ci: Step = { key: "7:ci:0", state: "ci", startedAt: 4, outcome: { kind: "green" } };
  assert(
    !directLandEarned([...reviewSteps, ci]),
    "CI green does not make a skipped review land",
  );
});

// An adopted skip does not run the adoption gate either: no checks hide behind the early return.
{
  const ctx = ctxFor("/tmp", "a".repeat(40), "lean/issue-7");
  ctx.steps.push({
    key: "7:ready:0",
    state: "ready",
    startedAt: 1,
    outcome: { kind: "adopted", adoptedHead: "a".repeat(40) },
  });
  const deps = depsWith({
    exec: async () => {
      throw new Error("the adopted gate must not run on a skip");
    },
    loadConfig: async () => defaultConfig(),
    fetchIssueBody: async () => "body",
  });
  const read = await preChildReads(ctx, deps, ctx.run.baseSha, false);
  assert(read.gateRun === undefined, "a skipped adopted review performs no gate checks");
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-switch");
