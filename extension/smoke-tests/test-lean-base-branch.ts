#!/usr/bin/env bun
/**
 * `--base <branch>` — a work-lean run can stack on a branch the caller names, and its
 * PR opens against that branch.
 *
 * Without the option a run bases on the fetched default branch and the forge answers the
 * PR's target itself; the rows marked CONTROL pin that nothing moved. With it:
 *
 *   (a) the caller-named base seeds from the FETCHED `origin/<branch>` only — a local
 *       branch of the same name that the remote does not hold loses to the remote tip,
 *       and the pair plus the caller's name reach the seed;
 *   (b) a base the remote does not hold refuses the run at `ready` — exit 11, the rule
 *       names the branch, `decline` posts once, and neither `direct` nor `develop` ever
 *       runs: no worktree and no dispatch behind a branch that does not exist;
 *   (c) the record carries the base pair and the caller's name, and the launch line
 *       names the base the run used;
 *   (d) `publish` tells the forge the base only for a run that was given one — a
 *       stacked run's `prCreate` opts carry the branch name, a plain run's carry none;
 *   (e) the verb takes `--base` as an argument, hands it to the engine as `base`, and
 *       hands nothing when the flag was not said; a name git will not take is refused
 *       as bad arguments without a network call.
 *
 * Everything is offline: `origin` is a local bare repo (the fixtures), the failing fetch
 * for a missing branch is what a real git answers to a remote that does not hold the
 * name, and the forge in (d) is the recording fake.
 */

import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { planLeanVerb } from "../src/headless/work-lean-plan.ts";
import { handlersFor, leanSeed, summarize } from "../src/lean/command.ts";
import { runLean } from "../src/lean/engine.ts";
import { loadRun } from "../src/lean/state-store.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { makeAssert, tempDir } from "./lib/lean-engine-fixtures.ts";
import { runPublish } from "./lib/lean-publish-fixture.ts";
import { BODY, fakeGhDir, originRepo, withStubForge } from "./lib/lean-seed-fixtures.ts";
import { fakeRun, verbRun } from "./lib/work-lean-verb-fixture.ts";

const { assert, failures } = makeAssert();

/** One git read of a repository the case names. The target is REQUIRED so a fixture can
 * never commit into the checkout it happens to run from. */
function git(repoRoot: string, args: string[], commit = false): string {
  if (repoRoot === "") throw new Error("git: a repository target is required");
  const r = spawnSync("git", ["-C", repoRoot, ...args], {
    encoding: "utf8",
    env: {
      ...gitTestEnv(),
      ...(commit
        ? {
            GIT_AUTHOR_NAME: "t",
            GIT_AUTHOR_EMAIL: "t@t",
            GIT_COMMITTER_NAME: "t",
            GIT_COMMITTER_EMAIL: "t@t",
          }
        : {}),
    },
  });
  if (r.status !== 0)
    throw new Error(`git -C ${repoRoot} ${args.join(" ")} failed: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

/** A `feature-x` branch that origin holds at one commit and the clone holds at a DIFFERENT
 * one: the stale-base shape, on the caller's branch instead of the mainline. Returns the
 * two shas so the rows can name what must and must not be the base. */
function divergedFeature(repoRoot: string, tip: string): { remote: string; local: string } {
  const work = path.join(path.dirname(repoRoot), "lean-base-branch-ahead");
  git(repoRoot, ["worktree", "add", "--detach", work, tip]);
  writeFileSync(path.join(work, "stacked.txt"), "stacked\n", "utf8");
  git(work, ["add", "-A"]);
  git(work, ["commit", "-q", "-m", "the branch the remote holds"], true);
  const remote = git(work, ["rev-parse", "HEAD"]);
  git(work, ["push", "-q", "origin", "HEAD:refs/heads/feature-x"]);
  writeFileSync(path.join(work, "local-only.txt"), "local\n", "utf8");
  git(work, ["add", "-A"]);
  git(work, ["commit", "-q", "-m", "the local move the remote never saw"], true);
  const local = git(work, ["rev-parse", "HEAD"]);
  git(repoRoot, ["update-ref", "refs/heads/feature-x", local]);
  git(repoRoot, ["worktree", "remove", "--force", work]);
  return { remote, local };
}

// ── (a) the caller-named base is the fetched remote tip; a same-named local branch loses.
{
  const repo = originRepo();
  try {
    const { remote, local } = divergedFeature(repo.repoRoot, repo.tip);
    assert(
      remote !== local,
      `the fixture made feature-x diverge (remote ${remote}, local ${local})`,
    );
    const seed = await leanSeed(repo.repoRoot, "feature-x");
    assert(
      seed.baseSha === remote,
      `the base is the fetched remote tip of the caller's branch (got ${JSON.stringify(seed.baseSha)}, remote ${remote}, stale local ${local})`,
    );
    assert(
      seed.baseRef === "origin/feature-x",
      `the seed names the fetched ref it read the base from (got ${JSON.stringify(seed.baseRef)})`,
    );
    assert(
      seed.callerBase === "feature-x",
      `the seed records the branch its caller named (got ${JSON.stringify(seed.callerBase)})`,
    );
    assert(seed.infra !== true, `a held branch is no fault (got ${JSON.stringify(seed)})`);
  } finally {
    repo.dispose();
  }
}

// ── (b) a base the remote does not hold refuses the run before any step of work.
{
  const repo = originRepo();
  try {
    const seed = await leanSeed(repo.repoRoot, "ghost-branch");
    assert(seed.baseSha === "", `a missing base seeds nothing (got ${JSON.stringify(seed)})`);
    assert(
      seed.infra !== true,
      `a remote that simply lacks the branch is no fault (got ${JSON.stringify(seed)})`,
    );
    assert(
      (seed.why ?? "").includes("origin/ghost-branch"),
      `the seed's reason names the branch it did not find (got ${JSON.stringify(seed.why)})`,
    );
    const dir = tempDir();
    try {
      let declineRan = 0;
      const dispatched: string[] = [];
      const handlers = {
        ...handlersFor(dir.dir, 4230, {}, seed),
        direct: async () => {
          dispatched.push("direct");
          return { kind: "delivered" } as const;
        },
        develop: async () => {
          dispatched.push("develop");
          return { kind: "delivered" } as const;
        },
        decline: async () => {
          declineRan++;
          return { kind: "done" } as const;
        },
      };
      const result = await withStubForge(fakeGhDir(BODY), () =>
        runLean({
          repoRoot: dir.dir,
          issue: 4230,
          handlers,
          seed: { version: seed.version, baseSha: seed.baseSha },
          now: () => 9,
        }),
      );
      assert(
        result.state === "not-ready" && result.code === 11,
        `a missing caller-named base ends not-ready at exit 11 (got ${result.state} exit ${result.code})`,
      );
      assert(
        dispatched.length === 0,
        `no develop or direct ran behind the refusal (dispatched ${JSON.stringify(dispatched)})`,
      );
      assert(
        !existsSync(path.join(dir.dir, ".worktrees")),
        "no worktree was created behind the refusal",
      );
      assert(
        declineRan === 1,
        `the refusal is reported once on the issue (decline ran ${declineRan}×)`,
      );
      assert(
        JSON.stringify(result.run.steps).includes("origin/ghost-branch"),
        "the rule recorded on the step names the branch that was not found on the remote",
      );
    } finally {
      dir.cleanup();
    }
  } finally {
    repo.dispose();
  }
}

// ── (c) the record carries the pair and the caller's name, and the launch line names the base.
{
  const repo = originRepo();
  try {
    const { remote } = divergedFeature(repo.repoRoot, repo.tip);
    const seed = await leanSeed(repo.repoRoot, "feature-x");
    const dir = tempDir();
    try {
      const handlers = handlersFor(dir.dir, 4231, {}, seed);
      const result = await withStubForge(fakeGhDir(BODY), () =>
        runLean({
          repoRoot: dir.dir,
          issue: 4231,
          handlers: { ...handlers, ready: async () => ({ kind: "ok" }) },
          seed: {
            version: seed.version,
            baseSha: seed.baseSha,
            baseRef: seed.baseRef,
            callerBase: seed.callerBase,
          },
          now: () => 11,
        }),
      );
      assert(
        result.run.baseSha === remote && result.run.baseRef === "origin/feature-x",
        `the record carries the fetched pair (got ${JSON.stringify([result.run.baseSha, result.run.baseRef])})`,
      );
      assert(
        result.run.callerBase === "feature-x",
        `the record names the branch its caller chose (got ${JSON.stringify(result.run.callerBase)})`,
      );
      const line = summarize({ run: result.run, code: result.code, state: result.state }, 4231);
      assert(
        line.includes("origin/feature-x@") && line.includes(remote),
        `the launch line names the base the run used (got ${JSON.stringify(line)})`,
      );
      // A resumed run reads the record, not a seed: the caller's name has to survive the file.
      const reloaded = loadRun(dir.dir, 4231);
      assert(
        reloaded?.callerBase === "feature-x" && reloaded?.baseRef === "origin/feature-x",
        `the saved record hands the pair and the caller's name back on load (got ${JSON.stringify([reloaded?.callerBase, reloaded?.baseRef])})`,
      );
    } finally {
      dir.cleanup();
    }
  } finally {
    repo.dispose();
  }
}

// ── (d) publish tells the forge the base only for a run that was given one.
{
  const r = await runPublish({ issue: 4240, stackOn: "feature-x" });
  assert(r.outcome?.kind === "ok", `(d) the stacked run publishes (got ${r.threw?.message})`);
  assert(
    r.forge.prCreateCalls.length === 1 && r.forge.prCreateCalls[0]?.baseBranch === "feature-x",
    `(d) prCreate was given the caller's branch as the PR's base (got ${JSON.stringify(r.forge.prCreateCalls[0]?.baseBranch)})`,
  );
  // CONTROL — no `--base`: the forge is asked exactly as before, with no base word at all.
  const c = await runPublish({ issue: 4241 });
  assert(c.outcome?.kind === "ok", `(d) the plain run publishes (got ${c.threw?.message})`);
  assert(
    c.forge.prCreateCalls.length === 1 && c.forge.prCreateCalls[0]?.baseBranch === undefined,
    `(d) CONTROL: a run nobody gave a base passes no base to prCreate (got ${JSON.stringify(c.forge.prCreateCalls[0]?.baseBranch)})`,
  );
}

// ── (e) the verb takes the flag, hands it down, and hands nothing when it was not said.
{
  assert(
    planLeanVerb(["4242", "--base", "feature-x"]).base === "feature-x",
    "the parser carries --base to the run",
  );
  assert(planLeanVerb(["4242"]).base === undefined, "CONTROL: no flag, no base in the plan");
  const bad = planLeanVerb(["4242", "--base", "x..y"]);
  assert(
    bad.refusal !== undefined && bad.issue === undefined,
    "a name git will not take as a ref is refused as bad arguments, without any run",
  );
  const stacked = await verbRun(["4243", "--base", "feature-x"], async () => ({
    summary: "work-lean #4243: landed (exit 0) — stacked",
    result: fakeRun({ code: 0, state: "landed" }),
  }));
  assert(stacked.code === 0, `the stacked run keeps the engine's code (got ${stacked.code})`);
  assert(
    stacked.mode?.base === "feature-x",
    `the engine was asked to stack on the named branch (got ${JSON.stringify(stacked.mode?.base)})`,
  );
  // CONTROL — without the flag the engine's opts carry no `base` key at all: the run it
  // starts is byte-identical to the one it started before the option existed.
  const plain = await verbRun(["4243"], async () => ({
    summary: "work-lean #4243: landed (exit 0) — plain",
    result: fakeRun({ code: 0, state: "landed" }),
  }));
  assert(
    plain.ran && !Object.hasOwn(plain.mode ?? {}, "base"),
    "CONTROL: without --base the engine is handed no base option at all",
  );
}

process.exit(failures());
