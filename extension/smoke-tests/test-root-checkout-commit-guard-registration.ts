#!/usr/bin/env bun
/** Registration, role, and mode rows for the protected-main-checkout guard. */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { registerRootCheckoutCommitGuard } from "../src/git-root-commit-guard.ts";
import { registerParentGuards } from "../src/parent-guards.ts";
import { SESSION_REPO_ROOT_ENV, runWithSessionRepoRoot } from "../src/session-repo-root.ts";
import { buildResumedChildEnv, buildSpawnChildEnv } from "../src/spawn-child-env.ts";
import { registerModeIndependentGuards } from "../src/subagent-guard-guards.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { buildGitConfigFixture, removeGitConfigFixture } from "./lib/git-config-guard-fixture.ts";
import { askHandlers, fakePi, withEnv } from "./lib/git-config-guard-harness.ts";
import { contextOf, shippedExecutor } from "./lib/git-config-guard-mutant.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";

const fx = buildGitConfigFixture();
const context = contextOf(fx.main);
const env = gitTestEnv();

for (const role of [
  "developer",
  "ops",
  "explore",
  "adversarial-developer",
  "code-review-specialist",
  "project-manager",
]) {
  await withEnv({ PI_ENSEMBLE_ROLE: role }, async () => {
    const { pi, handlers } = fakePi();
    registerRootCheckoutCommitGuard(pi, {
      execFn: shippedExecutor(),
      context,
      cwd: fx.main,
      env,
    });
    const main = await askHandlers(handlers, "git add -A", fx.main);
    assert(main.blocked, `${role} is covered by the every-role guard`);
    const linked = await askHandlers(handlers, "git add -A", fx.worktree);
    assert(!linked.blocked, `${role} may add in a linked worktree`);
    const outside = await askHandlers(handlers, "git add -A", fx.outside);
    assert(!outside.blocked, `${role} may add in a scratch repository`);
  });
}

for (const mode of [undefined, "1"]) {
  await withEnv({ PI_ENSEMBLE_SUBAGENT_MODE: mode }, async () => {
    const { pi, handlers } = fakePi();
    registerRootCheckoutCommitGuard(pi, {
      execFn: shippedExecutor(),
      context,
      cwd: fx.main,
      env,
    });
    const result = await askHandlers(handlers, "git commit -m base", fx.main);
    assert(result.blocked, `the guard is armed in mode ${mode ?? "trust"}`);
  });
}

{
  const { pi, handlers } = fakePi();
  registerRootCheckoutCommitGuard(pi, {
    execFn: shippedExecutor(),
    env: { ...env, [SESSION_REPO_ROOT_ENV]: fx.main },
  });
  assert(
    !(await askHandlers(handlers, "git add -A", fx.outside)).blocked,
    "a scratch-cwd child keeps the session checkout as its protected root",
  );
  assert(
    (await askHandlers(handlers, `git -C ${fx.main} add -A`, fx.outside)).blocked,
    "the same child still refuses a write aimed back at the session main",
  );
}

{
  const plan = {
    forge: { socketPath: undefined, configDir: undefined, secret: undefined },
    ready: Promise.resolve(),
  } as never;
  const spawned = buildSpawnChildEnv(
    { role: "developer" },
    plan,
    { sessionRepoRoot: fx.main },
    fx.root,
    process.cwd(),
  );
  assert(spawned[SESSION_REPO_ROOT_ENV] === fx.main, "spawn env carries the session root");
  const resumed = buildResumedChildEnv("developer", fx.root);
  assert(
    resumed[SESSION_REPO_ROOT_ENV] === (process.env[SESSION_REPO_ROOT_ENV] ?? process.cwd()),
    "resumed env carries the session root",
  );
  const contextual = runWithSessionRepoRoot(fx.main, () =>
    buildSpawnChildEnv({ role: "developer" }, plan, {}, fx.root, fx.outside),
  );
  assert(
    contextual[SESSION_REPO_ROOT_ENV] === fx.main,
    "an async dispatch tree carries its session root into a scratch-cwd child",
  );
  const contextualResumed = runWithSessionRepoRoot(
    fx.main,
    () => buildResumedChildEnv("developer", fx.root),
  );
  assert(
    contextualResumed[SESSION_REPO_ROOT_ENV] === fx.main,
    "a resumed child in an async dispatch tree carries its session root",
  );
}

{
  const { pi, handlers } = fakePi();
  registerRootCheckoutCommitGuard(pi, { execFn: shippedExecutor(), cwd: fx.main, env });
  assert(
    (await askHandlers(handlers, "git add -A", fx.main)).blocked,
    "the production context protects main",
  );
  assert(
    !(await askHandlers(handlers, "git add -A", fx.worktree)).blocked,
    "the production context allows a linked worktree",
  );
  assert(
    !(await askHandlers(handlers, "git add -A", fx.outside)).blocked,
    "the production context allows scratch",
  );
}

{
  const { pi, handlers } = fakePi();
  const opts = { execFn: shippedExecutor(), context, cwd: fx.main, env };
  registerRootCheckoutCommitGuard(pi, opts);
  registerRootCheckoutCommitGuard(pi, opts);
  assert(handlers.length === 1, "registration is idempotent per API object");
}

{
  const { pi, handlers } = fakePi();
  registerParentGuards(pi, { execFn: shippedExecutor(), context, cwd: fx.main, env });
  const result = await askHandlers(handlers, "git add -A", fx.main);
  assert(result.blocked, "the parent path registers the guard");
}

for (const mode of [undefined, "1"]) {
  await withEnv({ PI_ENSEMBLE_SUBAGENT_MODE: mode }, async () => {
    const mainRoot = execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd: process.cwd(),
      encoding: "utf8",
      env,
    })
      .split("\n")
      .find((line) => line.startsWith("worktree "))
      ?.slice("worktree ".length);
    assert(mainRoot !== undefined, "the real checkout has a main worktree");
    const child = fakePi();
    registerModeIndependentGuards(child.pi);
    const childResult = await askHandlers(
      child.handlers,
      `git -C ${mainRoot} add -A`,
      process.cwd(),
    );
    assert(childResult.blocked, `the shared child registration refuses in mode ${mode ?? "trust"}`);
    const parent = fakePi();
    registerParentGuards(parent.pi);
    const parentResult = await askHandlers(
      parent.handlers,
      `git -C ${mainRoot} add -A`,
      process.cwd(),
    );
    assert(parentResult.blocked, `the parent registration refuses in mode ${mode ?? "trust"}`);
  });
}

{
  const child = readFileSync(new URL("../src/subagent-guard-guards.ts", import.meta.url), "utf8");
  const parent = readFileSync(new URL("../src/parent-guards.ts", import.meta.url), "utf8");
  assert(
    child.includes("registerRootCheckoutCommitGuard(pi)"),
    "the shared child block registers the guard",
  );
  assert(
    /registerRootCheckoutCommitGuard\(pi, opts\)/.test(parent),
    "the parent block registers the guard",
  );
}

removeGitConfigFixture(fx);
console.log(`\nexit ${exit}`);
process.exit(exit);
