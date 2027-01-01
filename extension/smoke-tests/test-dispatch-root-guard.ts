#!/usr/bin/env bun
/** Dispatch-time protected-main-checkout rows. */

import { assertDispatchRootCwd, rootDispatchCwdRefusal } from "../src/dispatch-root-guard.ts";
import { runWithReviewerTree } from "../src/spawn-reviewer-isolation.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { buildGitConfigFixture, removeGitConfigFixture } from "./lib/git-config-guard-fixture.ts";
import { contextOf, shippedExecutor } from "./lib/git-config-guard-mutant.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";

const fx = buildGitConfigFixture();
const context = contextOf(fx.main);
const ask = shippedExecutor();
const env = gitTestEnv();

async function refusal(role: string, cwd: string): Promise<string | undefined> {
  return rootDispatchCwdRefusal(role, cwd, ask, env, context);
}

assert(
  (await refusal("developer", fx.main))?.includes("protected main checkout") === true,
  "developer at main is refused",
);
assert(
  (await refusal("developer", fx.worktree)) === undefined,
  "developer in a linked worktree is allowed",
);
assert((await refusal("developer", fx.outside)) === undefined, "developer in scratch is allowed");
assert(
  (await refusal("developer", fx.nonrepo)) === undefined,
  "unresolved dispatch cwd is left to the command guard",
);
assert((await refusal("ops", fx.main)) === undefined, "ops keeps the repository root at dispatch");
assert((await refusal("explore", fx.main)) === undefined, "read-only explore keeps its root cwd");

let error = "";
try {
  await assertDispatchRootCwd(
    { role: "developer", prompt: "test", cwd: fx.main },
    { ask, env, context, sessionRepoRoot: fx.main },
  );
} catch (caught) {
  error = (caught as Error).message;
}
assert(error.includes("protected main checkout"), "assertDispatchRootCwd throws the named refusal");

await assertDispatchRootCwd(
  { role: "ops", prompt: "test", cwd: fx.main },
  { ask, env, context, sessionRepoRoot: fx.main },
);
assert(true, "ops dispatch assertion stays allowed at the root");

const fakeResult = { role: "ops", ok: true, text: "", toolUses: [], ms: 0, exitCode: 0 };
let directError = "";
try {
  await runWithReviewerTree(
    { role: "developer", prompt: "test", cwd: fx.main },
    async () => fakeResult,
    fx.main,
  );
} catch (caught) {
  directError = (caught as Error).message;
}
assert(
  directError.includes("protected main checkout"),
  "direct spawn uses the session repository root",
);
const wrapped = await runWithReviewerTree(
  { role: "ops", prompt: "test", cwd: fx.main },
  async () => fakeResult,
  fx.main,
);
assert(wrapped === fakeResult, "runWithReviewerTree keeps an allowed ops dispatch");

removeGitConfigFixture(fx);
console.log(`\nexit ${exit}`);
process.exit(exit);
