/**
 * smoke-tests/test-lean-direct-early-review-guards — the early proof reviewer's guards, each row a
 * mutant the first suite let live (#2676, #2800).
 *
 *  (R) refs: a third party's sha on origin's branch, or another PR's ref, discards; this run's own PR
 *      ref moving with publish's push is publish's and is claimed;
 *  (S) the review's own stop discards (aborted, billed, `earlyDiscarded=stopped`);
 *  (F) a claimed child that failed, or that its budget ended, falls back to one serial review;
 *  (W) no start with the proof review off or on a verified run;
 *  (C) the early clock: its own review entry (an older review on the log does not stop it), and a stop
 *      at the start sends no child;
 *  (A) an abort before the scratch tree, and a config that could not be read, clone nothing;
 *  (J) the early abort and the budget's own signal both reach the child.
 */
import { existsSync } from "node:fs";
import { endEarlyReview, startEarlyReview } from "../src/lean-direct-early-review.ts";
import { buyProofReviewer } from "../src/lean-direct-proof-reviewer.ts";
import type { BudgetArms } from "../src/lean/step-budget.ts";
import { withEnv } from "./lib/env-scope.ts";
import { BODY, EARLY_ENV, earlyRow, held, sidecarOf } from "./lib/lean-direct-early-fixture.ts";
import { reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  BRANCH,
  type ReviewDeps,
  cleanupRoots,
  ctxFor,
  depsWith,
  git,
  makeRepo,
  result,
} from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const CLEAN = "REVIEW: DONE";
const PR = "https://forge.invalid/o/r/pull/9";
const originOf = (repoRoot: string) => git(repoRoot, "remote", "get-url", "origin");
const inOrigin = (repoRoot: string, ...argv: string[]) =>
  git(repoRoot, `--git-dir=${originOf(repoRoot)}`, ...argv);
const claimed = (reason: string) => / earlyStartedAt=\d+ earlyEndedAt=\d+/.test(reason);

// (R) a third party moves origin's branch to a sha publish never pushed, after publish.
{
  const r = await earlyRow({
    env: "1",
    early: reviewer({}, CLEAN),
    beforeReview: (repoRoot) => {
      const head = git(repoRoot, "rev-parse", `origin/${BRANCH}`);
      const x = inOrigin(
        repoRoot,
        "commit-tree",
        `${head}^{tree}`,
        "-p",
        head,
        "-m",
        "a third party",
      );
      inOrigin(repoRoot, "update-ref", `refs/heads/${BRANCH}`, x);
    },
  });
  assert(
    r.reason.includes(" earlyDiscarded=refs") && r.serialBriefs.length === 1,
    `(R) another sha on origin's branch discards the early reply (${r.reason})`,
  );
}
// (R) a reused open PR: its head ref existed before the start and moves with publish's push.
for (const [tag, pr, keeps] of [
  ["own PR", PR, true],
  ["another PR", "https://forge.invalid/o/r/pull/8", false],
] as [string, string, boolean][]) {
  let old = "";
  const r = await earlyRow({
    env: "1",
    early: reviewer({}, CLEAN),
    prUrl: pr,
    beforeStart: (ctx) => {
      old = git(ctx.repoRoot, "rev-parse", `origin/${BRANCH}`);
      inOrigin(ctx.repoRoot, "update-ref", "refs/pull/9/head", old);
    },
    beforeReview: (repoRoot) => {
      inOrigin(
        repoRoot,
        "update-ref",
        "refs/pull/9/head",
        git(repoRoot, "rev-parse", `origin/${BRANCH}`),
      );
    },
  });
  assert(
    keeps
      ? claimed(r.reason) && r.serialBriefs.length === 0
      : r.reason.includes(" earlyDiscarded=refs") && r.serialBriefs.length === 1,
    `(R ${tag}) refs/pull/9/head moving with the push is ${keeps ? "publish's" : "not this run's"} (${r.reason})`,
  );
}

// (S) the review's own stop: discarded, not claimed, and billed.
{
  const child = held(CLEAN);
  const r = await earlyRow({
    env: "1",
    early: child.dispatch,
    between: ({ ctx }) => {
      ctx.run.deadlineMs = 1;
    },
  });
  assert(
    child.aborted() &&
      r.outcome?.kind === "error" &&
      r.reason.includes(" earlyDiscarded=stopped") &&
      r.rows.includes("proof-reviewer"),
    `(S) the review's stop aborts, bills and names it (${child.aborted()} ${r.rows.join()}: ${r.reason})`,
  );
}

// (F) a claimed child that failed, or that its own budget ended, is replaced by one serial review.
for (const tag of ["failed", "budget"] as const) {
  const r = await earlyRow({
    env: "1",
    // The budget's hook sees five turns against a ceiling of one: a breach with the child still `ok`.
    early: async (_s, o) => {
      if (tag === "budget") o.onProgress?.({ turns: 5, totalTokens: 0 } as never);
      return result({
        role: "developer",
        text: CLEAN,
        ...(tag === "failed" ? { ok: false, exitCode: 1 } : {}),
      });
    },
    serial: async () => result({ role: "developer", text: CLEAN }),
    ...(tag === "budget"
      ? {
          config: (c) => ({
            ...c,
            budgets: { ...c.budgets, review: { turns: 1, tokens: 0, minutes: 0 } },
          }),
        }
      : {}),
  });
  assert(
    r.reason.includes(" earlyDiscarded=failed") &&
      r.serialBriefs.length === 1 &&
      r.rows.filter((x) => x === "proof-reviewer").length === 2,
    `(F ${tag}) one serial review replaces it, and both are billed (${r.rows.join()}: ${r.reason})`,
  );
}

// (W) no start with the proof review off, or on a run a `verify` already decided.
{
  const off = await earlyRow({
    env: "1",
    early: reviewer({}, CLEAN),
    envOver: { PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: "0" },
  });
  const verified = await earlyRow({
    env: "1",
    early: reviewer({}, CLEAN),
    beforeStart: (ctx) => {
      ctx.steps.push({
        key: "7:verify:0",
        state: "verify",
        startedAt: 1,
        outcome: { kind: "green" },
      });
    },
  });
  assert(
    off.starts[0]?.started === false && off.starts[0]?.why === "no-proof-review",
    `(W) proof review off: no start (${JSON.stringify(off.starts)})`,
  );
  assert(
    verified.starts[0]?.started === false && verified.starts[0]?.why === "verified",
    `(W) a verified run: no start (${JSON.stringify(verified.starts)})`,
  );
  assert(off.earlyBriefs.length + verified.earlyBriefs.length === 0, "(W) neither sent a child");
}

// (C) the early clock is its own: an older review on the log does not stop it…
{
  const r = await earlyRow({
    env: "1",
    early: reviewer({}, CLEAN),
    config: (c) => ({
      ...c,
      budgets: { ...c.budgets, review: { turns: 0, tokens: 0, minutes: 1 } },
    }),
    waitChild: false,
    startCtx: (ctx) => ({
      ...ctx,
      steps: [...ctx.steps, { key: "7:review:0", state: "review", startedAt: 1 - 2 * 60_000 }],
    }),
  });
  assert(
    r.earlyBriefs.length === 1 && claimed(r.reason),
    `(C) the early reviewer runs on its own review entry (${r.earlyBriefs.length}: ${r.reason})`,
  );
}
// …and a stop at its start sends no child.
{
  const r = await earlyRow({
    env: "1",
    early: reviewer({}, CLEAN),
    waitChild: false,
    startCtx: (ctx) => ({ ...ctx, run: { ...ctx.run, deadlineMs: 1 } }),
  });
  assert(
    r.earlyBriefs.length === 0 && r.reason.includes(" earlyDiscarded=clock"),
    `(C) a stopped early clock sends nobody (${r.earlyBriefs.length}: ${r.reason})`,
  );
}

// (A) a config the early start could not read clones nothing and sends nobody.
{
  const clones: string[] = [];
  const base = depsWith({});
  const r = await earlyRow({
    env: "1",
    early: reviewer({}, CLEAN),
    waitChild: false,
    earlyOver: {
      loadConfig: async () => {
        throw new Error("unreadable");
      },
      exec: (cmd, o) => {
        if (o?.argv?.includes("clone")) clones.push("clone");
        return base.exec(cmd, o);
      },
    },
    // Time for a start that read no config to reach its tree, were it to go on.
    between: () => new Promise((x) => setTimeout(x, 500)),
  });
  assert(
    clones.length === 0 &&
      r.earlyBriefs.length === 0 &&
      r.reason.includes(" earlyDiscarded=config-unread"),
    `(A) config-unread: no clone, no child (${clones.length} ${r.earlyBriefs.length}: ${r.reason})`,
  );
}
// (A) aborted before its scratch tree: the run's end right after the start clones nothing.
{
  const { repoRoot, baseSha } = makeRepo();
  const ctx = ctxFor(repoRoot, baseSha, BRANCH);
  const seen: string[] = [];
  const base = depsWith({ fetchIssueBody: async () => BODY });
  const deps: ReviewDeps = {
    ...base,
    exec: (cmd, o) => {
      seen.push((o?.argv ?? []).join(" "));
      return base.exec(cmd, o);
    },
    dispatch: async () => {
      seen.push("dispatch");
      return result({ role: "developer", text: CLEAN });
    },
  };
  await withEnv({ [EARLY_ENV]: "1", PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: undefined }, async () => {
    startEarlyReview(ctx, deps, baseSha, BODY, 8);
    await endEarlyReview(repoRoot, 7);
  });
  const end = sidecarOf(repoRoot);
  assert(
    !seen.some((a) => / clone /.test(` ${a} `) || a === "dispatch") &&
      end[0]?.fate === "aborted" &&
      end[0]?.row === undefined,
    `(A) an abort before the tree clones nothing and bills nothing (${seen.join(" | ")})`,
  );
  assert(!existsSync(`${repoRoot}/.worktrees/lean-7-proof-1`), "(A) no scratch tree");
}

// (J) the child's signal carries both aborts: the early start's own and the budget's.
for (const which of ["early", "budget"] as const) {
  const early = new AbortController();
  const budget = new AbortController();
  let got: AbortSignal | undefined;
  const arm = (): BudgetArms =>
    ({ opts: { signal: budget.signal }, fired: () => undefined }) as unknown as BudgetArms;
  await buyProofReviewer({
    deps: depsWith({
      dispatch: async (_s, o) => {
        got = o.signal;
        return result({ role: "developer", text: CLEAN });
      },
    }),
    repoRoot: "/nonexistent",
    issue: 7,
    issueBody: BODY,
    run: ctxFor("/nonexistent", "0".repeat(40), BRANCH).run,
    base: "0".repeat(40),
    head: "1".repeat(40),
    directVerify: undefined,
    gateRunning: true,
    testRunner: undefined,
    scratch: "/nonexistent/.worktrees/x",
    arm,
    rows: [],
    signal: early.signal,
  });
  (which === "early" ? early : budget).abort();
  assert(got?.aborted === true, `(J) the ${which} abort reaches the child`);
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("test-lean-direct-early-review-guards: all assertions passed");
