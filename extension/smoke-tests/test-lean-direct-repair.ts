#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { isRepairable } from "../src/lean-direct-certificate-read.ts";
import type { ProofBlocking } from "../src/lean-direct-fields.ts";
import { DIRECT_COMPLETE_FIX_CONTRACT } from "../src/lean-direct-prompt.ts";
import { proofBlockingRows } from "../src/lean-direct-proof-record.ts";
import {
  directRepairPrompt,
  directRepairVisit,
  runDirectRepair,
} from "../src/lean-direct-repair.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import { defaultConfig } from "../src/lean/config.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { MAX_BUILD_ATTEMPTS, next } from "../src/lean/machine.ts";
import type { PublishDeps } from "../src/lean/publish-deps.ts";
import { pushLeaseTarget } from "../src/lean/publish-republish.ts";
import { publishOutcome } from "../src/lean/publish.ts";
import { foldLog } from "../src/lean/resume.ts";
import { type PiSpec, renderPiSpec } from "../src/lean/spec.ts";
import {
  type LeanRun,
  type Outcome,
  type Step,
  createRun,
  loadRun,
  saveRun,
} from "../src/lean/state.ts";
import { writeCloneMainlineRef } from "./lib/git-test-env.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { git, result, stepGitEnv } from "./lib/lean-review-fixtures.ts";

const SWITCH = "PI_ENSEMBLE_LEAN_DIRECT_LAND";
const A = "a".repeat(40);
const B = "b".repeat(40);
const row: ProofBlocking = {
  severity: "HIGH",
  claim: "the helper is wrong",
  check: "proof/check.sh",
  command: "sh proof/check.sh",
  checkText: "echo AssertionError: wrong",
};
const certificate = (causes: string[]): Outcome =>
  ({
    kind: "done",
    directCertificate: { causes },
    ...(causes.join() === "finding-remaining" ? { proofBlocking: [row] } : {}),
  }) as unknown as Outcome;
const directStep = (head = A, key = "7:direct:0"): Step => ({
  key,
  state: "direct",
  startedAt: 1,
  outcome: {
    kind: "delivered",
    directHead: head,
    directVerify: { verdict: "green", verifiedHead: head, reason: "green" },
    ticketReview: { rounds: 1, complete: true, left: [] },
  },
});
const publishStep = (head = A, key = "7:publish:0"): Step => ({
  key,
  state: "publish",
  startedAt: 2,
  outcome: { kind: "ok", publishedHead: head },
});
const reviewStep = (outcome: Outcome, key = "7:review:0"): Step => ({
  key,
  state: "review",
  startedAt: 3,
  outcome,
});
const routingRun = (steps: Step[], attempts = 1): LeanRun => {
  const run = createRun({
    issue: 7,
    version: "test",
    models: {},
    baseSha: A,
    branch: "lean/issue-7",
  });
  run.state = "review";
  run.counters.buildAttempts = attempts;
  run.steps = steps;
  return run;
};

process.env[SWITCH] = "1";
{
  const outcome = certificate(["finding-remaining"]);
  const first = next(routingRun([directStep(), publishStep()]), outcome);
  assert.equal(first.state, "direct");
  assert.equal(first.counters.buildAttempts, 2);
  assert.equal(first.counters.reviewDone, false);

  // Every hold buys a repair while a build round is left; the hold after the third repair hands back.
  const again = [reviewStep(outcome), directStep(B, "7:direct:1"), publishStep(B, "7:publish:1")];
  const second = next(routingRun([directStep(), publishStep(), ...again], 2), outcome);
  assert.equal(second.state, "direct");
  assert.equal(second.counters.buildAttempts, 3);
  assert.equal(second.counters.reviewDone, false);
  const third = next(routingRun([directStep(), publishStep(), ...again, ...again], 3), outcome);
  assert.equal(third.state, "direct");
  assert.equal(third.counters.buildAttempts, 4);
  const held = [directStep(), publishStep(), ...again, ...again, ...again];
  const fourth = next(routingRun(held, 4), outcome);
  assert.equal(fourth.state, "handback");
  assert.equal(fourth.counters.reviewDone, true);

  // A red gate alone is a repair without findings; a certificate that asked for none hands back.
  const gateOnly = { ...certificate(["gate-red"]), proofBlocking: [] } as Outcome;
  assert.equal(next(routingRun([directStep(), publishStep()]), gateOnly).state, "direct");
  const visited = [directStep(), publishStep(), reviewStep(gateOnly)];
  assert.deepEqual(directRepairVisit(visited, "7:direct:1")?.rows, []);
  assert.equal(
    next(routingRun([directStep(), publishStep()]), certificate(["gate-red"])).state,
    "handback",
  );
  assert.equal(
    next(routingRun([directStep(), publishStep()], MAX_BUILD_ATTEMPTS), outcome).state,
    "handback",
  );
  delete process.env[SWITCH];
  assert.equal(next(routingRun([directStep(), publishStep()]), outcome).state, "handback");
  process.env[SWITCH] = "1";
  const replayed = foldLog(
    routingRun([
      { key: "7:ready:0", state: "ready", startedAt: 0, outcome: { kind: "ok" } },
      directStep(),
      publishStep(),
      reviewStep(outcome),
    ]),
    "repair replay",
  ).pos;
  assert.equal(replayed.state, "direct");
  assert.equal(replayed.counters.buildAttempts, 2);
  // A run recorded before the repair round existed has no rows, and its log ends at the handback.
  const old = { ...outcome, proofBlocking: undefined } as Outcome;
  assert.equal(next(routingRun([directStep(), publishStep()]), old).state, "handback");
  console.log("✓ a held review buys a repair, at most three, and the fourth hold hands back");
}

{
  const root = mkdtempSync(path.join(tmpdir(), "lean-repair-record-"));
  try {
    const run = routingRun([reviewStep(certificate(["finding-remaining"]))]);
    saveRun(root, run);
    const loaded = loadRun(root, 7);
    assert.deepEqual(loaded?.steps[0]?.outcome?.proofBlocking, [row]);
    const malformed = loaded as LeanRun;
    const outcome = malformed.steps[0]?.outcome as Outcome;
    outcome.proofBlocking = [{ ...row, checkText: "x".repeat(20_001) }];
    saveRun(root, malformed);
    assert.throws(() => loadRun(root, 7), /checkText/);
    outcome.proofBlocking = [];
    saveRun(root, malformed);
    assert.deepEqual(loadRun(root, 7)?.steps[0]?.outcome?.proofBlocking, []);
    console.log("✓ proofBlocking survives save/load and malformed text is refused");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const spec: PiSpec = {
  problem: "make the helper work",
  size: "S",
  criteria: [{ id: "AC1", text: "the helper works", verify: "test" }],
};

{
  const rows = proofBlockingRows(
    [
      {
        severity: "HIGH",
        claim: "token ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa is exposed",
        check: "proof/check.sh",
        command: "sh proof/check.sh",
      },
    ],
    new Map([["proof/check.sh", Buffer.from("x".repeat(20_001))]]),
  );
  assert(rows[0]?.claim.includes("[REDACTED]") === true);
  assert.equal(rows[0]?.checkText.length, 20_000);
  const prompt = directRepairPrompt({
    issue: 7,
    worktree: "/tmp/worktree",
    head: A,
    spec,
    rows,
  });
  assert(prompt.includes(DIRECT_COMPLETE_FIX_CONTRACT));
  assert(prompt.includes("Do not commit or push"));
  assert(prompt.includes("see it fail"));
  assert(prompt.includes("Do not weaken any test"));
  assert(prompt.includes("say so in your reply and leave it"));
  assert(prompt.includes("```text"));
  assert(!prompt.includes("Project tests that are red"));
  const red = directRepairPrompt({
    issue: 7,
    worktree: "/tmp/worktree",
    head: A,
    spec,
    rows,
    gate: { verdict: "red", reason: "the gate's words", newlyFailing: ["tests/t.py::broke"] },
  });
  assert(red.includes("tests/t.py::broke") && red.includes("the gate's words"));
  const gateOnly = directRepairPrompt({
    issue: 7,
    worktree: "/tmp/worktree",
    head: A,
    spec,
    rows: [],
    gate: { verdict: "red", reason: "the gate's words", newlyFailing: ["tests/t.py::broke"] },
  });
  assert(gateOnly.includes("tests/t.py::broke") && gateOnly.includes("Do not weaken any test"));
  assert(!gateOnly.includes("finding"));
  assert(isRepairable(["gate-red", "finding-remaining"]) && isRepairable(["finding-remaining"]));
  assert(isRepairable(["gate-red"]) && !isRepairable([]));
  assert(!isRepairable(["gate-red", "roster-land-rule"]));
  assert(!isRepairable(["finding-remaining", "review-incomplete"]));
  console.log("✓ the repair brief redacts claims, clips checks and fences evidence");
}

function repairRepo() {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "lean-repair-git-"));
  git(repoRoot, "init", "-q", "-b", "main");
  put(repoRoot, "src.ts", "export const value = 1;\n");
  git(repoRoot, "add", "-A");
  git(repoRoot, "commit", "-q", "-m", "base");
  const baseSha = git(repoRoot, "rev-parse", "HEAD");
  const wt = path.join(repoRoot, ".worktrees", "lean-7");
  git(repoRoot, "worktree", "add", "-q", "-B", "lean/issue-7", wt, baseSha);
  put(wt, "src.ts", "export const value = 2;\n");
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "delivered");
  const delivered = git(wt, "rev-parse", "HEAD");
  const direct = directStep(delivered);
  const review = reviewStep(certificate(["finding-remaining"]));
  const current: Step = { key: "7:direct:1", state: "direct", startedAt: 4 };
  const run = createRun({
    issue: 7,
    version: "test",
    models: {},
    baseSha,
    branch: "lean/issue-7",
  });
  run.state = "direct";
  run.counters.buildAttempts = 2;
  run.steps = [direct, review, current];
  const ctx: HandlerCtx = {
    repoRoot,
    issue: 7,
    run,
    steps: run.steps,
    stepKey: current.key,
    now: () => 1,
  };
  const exec: DirectStepDeps["exec"] = (cmd, opts) =>
    execp(cmd, { ...(opts ?? {}), env: { ...stepGitEnv(), ...(opts?.env ?? {}) } });
  const config = {
    ...defaultConfig(),
    verify: { fast: "true", full: "true", test: "true" },
  };
  const deps: DirectStepDeps = {
    exec,
    ensureTree: async () => {
      throw new Error("repair must not provision or reset the base");
    },
    configure: async () => ({
      buildRow: {},
      verify: config.verify,
    }),
    arm: () => ({ opts: {}, fired: () => undefined }),
    buildAttempts: 2,
    maxBuildAttempts: MAX_BUILD_ATTEMPTS,
    verifyDeps: {
      exec,
      loadConfig: async () => config,
      fetchIssueBody: async () => "",
    },
    dispatch: async () => result({ role: "developer", text: "done" }),
  };
  return { repoRoot, wt, delivered, ctx, deps, direct, review };
}

{
  const { repoRoot, wt, delivered, ctx, deps, direct, review } = repairRepo();
  try {
    const visit = directRepairVisit(ctx.steps, ctx.stepKey);
    assert(visit !== undefined);
    assert.equal(visit.head, delivered);
    let childHead = "";
    deps.dispatch = async (spec) => {
      childHead = git(spec.cwd as string, "rev-parse", "HEAD");
      put(spec.cwd as string, "src.ts", "export const value = 3;\n");
      return result({ role: "developer", text: "fixed" });
    };
    const outcome = await runDirectRepair(ctx, deps, visit, { spec, body: "" });
    const head = git(wt, "rev-parse", "HEAD");
    assert.equal(childHead, delivered, "the repair child starts at the delivered head");
    assert.notEqual(head, delivered);
    assert.equal(git(wt, "rev-parse", "HEAD^"), delivered, "the repair commit is on top of it");
    assert.equal(outcome.kind, "delivered");
    assert.equal(outcome.directHead, head);
    assert.equal(outcome.directVerify?.verifiedHead, head);
    assert.deepEqual(outcome.ticketReview, direct.outcome?.ticketReview);
    assert.equal(review.outcome?.proofBlocking?.length, 1);
    console.log("✓ repair folds one new commit on the delivered head and carries ticketReview");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

// A repair that breaks the project's fast tier gets one fix round before it is published.
for (const fix of ["fixes it", "leaves it red", "dies"] as const) {
  const { repoRoot, wt, delivered, ctx, deps } = repairRepo();
  try {
    const visit = directRepairVisit(ctx.steps, ctx.stepKey);
    assert(visit !== undefined);
    const loadConfig = deps.verifyDeps?.loadConfig;
    assert(loadConfig !== undefined && deps.verifyDeps !== undefined);
    deps.verifyDeps = {
      ...deps.verifyDeps,
      loadConfig: async (root) => {
        const config = await loadConfig(root);
        return { ...config, verify: { ...config.verify, fast: "! grep -q SLIP src.ts" } };
      },
    };
    const prompts: string[] = [];
    deps.dispatch = async (child) => {
      prompts.push(child.prompt);
      const second = prompts.length > 1;
      if (second && fix === "dies") throw new Error("the child died");
      const slip = second && fix === "fixes it" ? "" : " // SLIP";
      put(child.cwd as string, "src.ts", `export const value = ${prompts.length + 2};${slip}\n`);
      return result({ role: "developer", text: "done" });
    };
    const outcome = await runDirectRepair(ctx, deps, visit, { spec, body: "" });
    const head = git(wt, "rev-parse", "HEAD");
    assert.equal(prompts.length, 2, `one repair and one fix round when the round ${fix}`);
    assert.match(prompts[1] ?? "", /The project tier that is red/);
    assert.equal(outcome.kind, "delivered");
    assert.equal(outcome.directHead, head);
    assert.equal(outcome.directVerify?.verifiedHead, head);
    assert.equal(outcome.directVerify?.verdict === "red", fix !== "fixes it");
    assert.equal(
      git(wt, "rev-list", "--count", `${delivered}..HEAD`),
      fix === "dies" ? "1" : "2",
      "the fix is a commit on top of the repair",
    );
    // A fix round that died may have left a half fix on the tree, so no child's own end speaks for it.
    assert.equal(outcome.childEnded, fix !== "dies", `the children ended by themselves: ${fix}`);
    console.log(`✓ a red repair gets one fix round, which ${fix}`);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

{
  const { repoRoot, delivered, ctx, deps } = repairRepo();
  try {
    const visit = directRepairVisit(ctx.steps, ctx.stepKey);
    assert(visit !== undefined);
    const outcome = await runDirectRepair(ctx, deps, visit, { spec, body: "" });
    assert.equal(outcome.kind, "delivered");
    assert.equal(outcome.directHead, delivered);
    assert.deepEqual(outcome.directVerify, ctx.steps[0]?.outcome?.directVerify);
    console.log("✓ an empty repair delivers the same head and earlier gate");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

{
  const { repoRoot, wt, ctx, deps } = repairRepo();
  try {
    put(wt, "src.ts", "export const value = 99;\n");
    git(wt, "add", "-A");
    git(wt, "commit", "-q", "-m", "somebody moved the branch");
    const visit = directRepairVisit(ctx.steps, ctx.stepKey);
    assert(visit !== undefined);
    await assert.rejects(
      runDirectRepair(ctx, deps, visit, { spec, body: "" }),
      /refusing to reset the worktree/,
    );
    console.log("✓ a moved branch is refused instead of reset");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
}

{
  const { repoRoot, wt, ctx, deps } = repairRepo();
  const origin = mkdtempSync(path.join(tmpdir(), "lean-repair-origin-"));
  try {
    const visit = directRepairVisit(ctx.steps, ctx.stepKey);
    assert(visit !== undefined);
    deps.dispatch = async (spec) => {
      put(spec.cwd as string, "src.ts", "export const value = 4;\n");
      return result({ role: "developer", text: "fixed" });
    };
    const repaired = await runDirectRepair(ctx, deps, visit, { spec, body: "" });
    const head = repaired.directHead;
    assert(typeof head === "string");
    git(origin, "init", "-q", "--bare");
    git(repoRoot, "remote", "add", "origin", origin);
    writeCloneMainlineRef(repoRoot, git);
    git(
      origin,
      "fetch",
      "-q",
      repoRoot,
      `refs/heads/${ctx.run.branch}:refs/heads/${ctx.run.branch}`,
    );
    const steps: Step[] = [
      ctx.steps[0] as Step,
      ctx.steps[1] as Step,
      { ...(ctx.steps[2] as Step), outcome: repaired },
    ];
    const publishCtx: HandlerCtx = {
      ...ctx,
      run: { ...ctx.run, state: "publish", steps },
      steps,
      stepKey: "7:publish:0",
    };
    const row = {
      number: 9,
      title: "t",
      body: "old",
      state: "OPEN",
      url: "https://forge.invalid/o/r/pull/9",
      headRefName: ctx.run.branch,
      baseRefName: "main",
      crossRepository: false,
      isDraft: true,
      labels: [],
    };
    let creates = 0;
    const forge = {
      issueView: async () => ({ title: "t" }),
      prList: async () => [row],
      prView: async () => row,
      prDraft: async () => {},
      prCreate: async () => {
        creates++;
        throw new Error("a second PR must not be created");
      },
    };
    const publishDeps = {
      exec: deps.exec,
      fetchBody: async () =>
        renderPiSpec({ problem: spec.problem, size: "S", criteria: spec.criteria }),
      forge: async () => forge,
      issueSpec: async () => undefined,
      specBlock: async () => undefined,
    } as unknown as PublishDeps;
    const lease = await pushLeaseTarget(
      publishDeps,
      forge as never,
      wt,
      head,
      ctx.run.branch,
      async () => visit.head,
      { prUrl: row.url, publishedHead: visit.head },
    );
    assert.equal(lease.standing?.url, row.url);
    const outcome = await publishOutcome(publishCtx, publishDeps);
    assert.equal(outcome.kind, "ok");
    assert.equal(creates, 0);
    assert.equal(git(wt, "rev-parse", "HEAD"), head);
    console.log("✓ a second publish pushes to the same PR and opens no other");
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
    rmSync(origin, { recursive: true, force: true });
  }
}

process.exit(0);
