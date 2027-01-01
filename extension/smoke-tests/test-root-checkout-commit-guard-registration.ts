#!/usr/bin/env bun
/** Registration and role/mode rows for the protected-main-checkout guard. */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import {
  buildGitConfigFixture,
  removeGitConfigFixture,
} from "./lib/git-config-guard-fixture.ts";
import { contextOf } from "./lib/git-config-guard-mutant.ts";
import {
  askHandlers,
  fakePi,
  withEnv,
} from "./lib/git-config-guard-harness.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { registerModeIndependentGuards } from "../src/subagent-guard-guards.ts";
import { registerParentGuards } from "../src/parent-guards.ts";
import {
  gitAsk,
  registerRootCheckoutCommitGuard,
} from "../src/git-root-commit-guard.ts";

const fx = buildGitConfigFixture();
const context = contextOf(fx.main);
const mainRoot = execFileSync("git", ["worktree", "list", "--porcelain"], {
  cwd: process.cwd(),
  encoding: "utf8",
  env: gitTestEnv(),
})
  .split("\n")
  .find((line) => line.startsWith("worktree "))
  ?.slice("worktree ".length);
assert(mainRoot !== undefined && mainRoot.length > 0, "the real checkout has a main worktree");

const pin = {
  PI_ENSEMBLE_ROLE: undefined,
  PI_ENSEMBLE_WRITE_ROOT: undefined,
  PI_ENSEMBLE_WRITE_REPO: undefined,
  PI_ENSEMBLE_WRITE_SCRATCH: undefined,
  PI_ENSEMBLE_CHILD_TMP: undefined,
  PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
};

for (const mode of [undefined, "1"]) {
  await withEnv({ ...pin, PI_ENSEMBLE_SUBAGENT_MODE: mode }, async () => {
    const child = fakePi();
    registerModeIndependentGuards(child.pi);
    const childResult = await askHandlers(
      child.handlers,
      `git -C ${mainRoot} add -A`,
      process.cwd(),
    );
    assert(childResult.blocked, `shared child registration refuses in mode ${mode ?? "trust"}`);
    const parent = fakePi();
    registerParentGuards(parent.pi);
    const parentResult = await askHandlers(
      parent.handlers,
      `git -C ${mainRoot} add -A`,
      process.cwd(),
    );
    assert(parentResult.blocked, `parent registration refuses in mode ${mode ?? "trust"}`);
  });
}

for (const role of [
  "developer",
  "ops",
  "explore",
  "adversarial-developer",
  "code-review-specialist",
  "project-manager",
]) {
  await withEnv({ ...pin, PI_ENSEMBLE_ROLE: role }, async () => {
    const { pi, handlers } = fakePi();
    registerRootCheckoutCommitGuard(pi, { execFn: gitAsk, context, cwd: fx.main });
    const main = await askHandlers(handlers, "git add -A", fx.main);
    assert(main.blocked, `${role} is covered by the every-role guard`);
    const linked = await askHandlers(handlers, "git add -A", fx.worktree);
    assert(!linked.blocked, `${role} may add in a linked worktree`);
    const outside = await askHandlers(handlers, "git add -A", fx.outside);
    assert(!outside.blocked, `${role} may add in a scratch repository`);
  });
}

{
  const { pi, handlers } = fakePi();
  registerRootCheckoutCommitGuard(pi, { execFn: gitAsk, context, cwd: fx.main });
  registerRootCheckoutCommitGuard(pi, { execFn: gitAsk, context, cwd: fx.main });
  assert(handlers.length === 1, "registration is idempotent per API object");
}

{
  const child = readFileSync(
    path.join(import.meta.dirname, "..", "src", "subagent-guard-guards.ts"),
    "utf8",
  );
  const parent = readFileSync(
    path.join(import.meta.dirname, "..", "src", "parent-guards.ts"),
    "utf8",
  );
  assert(child.includes("registerRootCheckoutCommitGuard(pi)"), "shared child block registers the guard");
  assert(
    /registerRootCheckoutCommitGuard\(pi(?:,\s*opts)?\)/.test(parent),
    "parent block registers the guard",
  );
}

removeGitConfigFixture(fx);
console.log(`\nexit ${exit}`);
process.exit(exit);
