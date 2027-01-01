/** A delivered lean run whose review or CI asks for a repair: its steps, and a repository that holds it. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import type { ProofBlocking } from "../../src/lean-direct-fields.ts";
import type { DirectStepDeps } from "../../src/lean-direct-step.ts";
import { defaultConfig } from "../../src/lean/config.ts";
import type { HandlerCtx } from "../../src/lean/engine.ts";
import { MAX_BUILD_ATTEMPTS } from "../../src/lean/machine.ts";
import type { PiSpec } from "../../src/lean/spec.ts";
import { type LeanRun, type Outcome, type Step, createRun } from "../../src/lean/state.ts";
import { put } from "./lean-build-fixture.ts";
import { git, result, stepGitEnv } from "./lean-review-fixtures.ts";

export const SWITCH = "PI_ENSEMBLE_LEAN_DIRECT_LAND";
export const A = "a".repeat(40);
export const B = "b".repeat(40);
export const row: ProofBlocking = {
  severity: "HIGH",
  claim: "the helper is wrong",
  check: "proof/check.sh",
  command: "sh proof/check.sh",
  checkText: "echo AssertionError: wrong",
};
export const certificate = (causes: string[]): Outcome =>
  ({
    kind: "done",
    directCertificate: { causes },
    ...(causes.join() === "finding-remaining" ? { proofBlocking: [row] } : {}),
  }) as unknown as Outcome;
export const directStep = (head = A, key = "7:direct:0"): Step => ({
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
export const publishStep = (head = A, key = "7:publish:0"): Step => ({
  key,
  state: "publish",
  startedAt: 2,
  outcome: { kind: "ok", publishedHead: head },
});
export const reviewStep = (outcome: Outcome, key = "7:review:0"): Step => ({
  key,
  state: "review",
  startedAt: 3,
  outcome,
});
export const routingRun = (steps: Step[], attempts = 1): LeanRun => {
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

export const spec: PiSpec = {
  problem: "make the helper work",
  size: "S",
  criteria: [{ id: "AC1", text: "the helper works", verify: "test" }],
};

export function repairRepo(baseFiles: Record<string, string> = {}) {
  const repoRoot = mkdtempSync(path.join(tmpdir(), "lean-repair-git-"));
  git(repoRoot, "init", "-q", "-b", "main");
  put(repoRoot, "src.ts", "export const value = 1;\n");
  for (const [rel, text] of Object.entries(baseFiles)) put(repoRoot, rel, text);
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
