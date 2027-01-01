#!/usr/bin/env bun
import assert from "node:assert/strict";
import { registerParentGuards } from "../src/parent-guards.ts";
import { askHandlers, fakePi } from "./lib/git-config-guard-harness.ts";
import { buildGitConfigFixture, removeGitConfigFixture } from "./lib/git-config-guard-fixture.ts";
import { contextOf, shippedExecutor } from "./lib/git-config-guard-mutant.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";

const fx = buildGitConfigFixture();
try {
  const { pi, handlers } = fakePi();
  registerParentGuards(pi, {
    execFn: shippedExecutor(),
    context: contextOf(fx.main),
    cwd: fx.main,
    env: gitTestEnv(),
  });
  const result = await askHandlers(
    handlers,
    `command env GIT_DIR=${fx.gitDir} git add -A`,
    fx.outside,
  );
  assert.equal(result.blocked, true, "env GIT_DIR behind command must still resolve to the protected main checkout");
} finally {
  removeGitConfigFixture(fx);
}
