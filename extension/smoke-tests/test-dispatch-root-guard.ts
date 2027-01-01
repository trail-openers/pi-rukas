#!/usr/bin/env bun
/** Dispatch-time rows for the protected main checkout. */

import { assert, exit } from "./lib/assert-rig.ts";
import {
  buildGitConfigFixture,
  removeGitConfigFixture,
} from "./lib/git-config-guard-fixture.ts";
import { contextOf } from "./lib/git-config-guard-mutant.ts";
import { gitAsk } from "../src/git-root-commit-guard.ts";
import {
  assertDispatchRootCwd,
  rootDispatchCwdRefusal,
} from "../src/dispatch-root-guard.ts";
import { dispatchCore, registerDispatchTools } from "../src/dispatch.ts";
import { runWithReviewerTree } from "../src/spawn-reviewer-isolation.ts";

const fx = buildGitConfigFixture();
const context = contextOf(fx.main);

async function refusal(role: string, cwd: string): Promise<string | undefined> {
  return rootDispatchCwdRefusal(role, cwd, gitAsk, process.env, context);
}

assert((await refusal("developer", fx.main))?.includes("protected main checkout") === true, "developer at main is refused");
assert((await refusal("developer", fx.worktree)) === undefined, "developer in a linked worktree is allowed");
assert((await refusal("developer", fx.outside)) === undefined, "developer in scratch is allowed");
assert((await refusal("developer", fx.nonrepo)) === undefined, "unresolved dispatch cwd is left to the command guard");
assert((await refusal("ops", fx.main)) === undefined, "ops keeps the repository root at dispatch");
assert((await refusal("explore", fx.main)) === undefined, "read-only explore keeps its root cwd");

let dispatchError = "";
try {
  await assertDispatchRootCwd(
    { role: "developer", prompt: "test", cwd: fx.main },
    { ask: gitAsk, context },
  );
} catch (error) {
  dispatchError = (error as Error).message;
}
assert(dispatchError.includes("protected main checkout"), "assertDispatchRootCwd throws the named refusal");

let coreError = "";
try {
  await dispatchCore(
    {} as never,
    { role: "developer", prompt: "test", cwd: fx.main },
    { sessionRepoRoot: fx.main },
  );
} catch (error) {
  coreError = (error as Error).message;
}
assert(coreError.includes("protected main checkout"), "dispatchCore refuses before starting a root developer job");
await assertDispatchRootCwd(
  { role: "ops", prompt: "test", cwd: fx.main },
  { ask: gitAsk, context },
);
assert(true, "ops dispatch assertion stays allowed at the root");

const fakeResult = { role: "ops", ok: true, text: "", toolUses: [], ms: 0, exitCode: 0 };
const wrapped = await runWithReviewerTree(
  { role: "ops", prompt: "test", cwd: fx.main },
  async () => fakeResult,
);
assert(wrapped === fakeResult, "runWithReviewerTree keeps an allowed ops dispatch");

let directSpawnError = "";
try {
  await runWithReviewerTree(
    { role: "developer", prompt: "test", cwd: fx.main },
    async () => fakeResult,
    fx.main,
  );
} catch (error) {
  directSpawnError = (error as Error).message;
}
assert(directSpawnError.includes("protected main checkout"), "direct spawn uses the session repository root");

const tools: Array<{
  name: string;
  execute: (
    id: string,
    params: unknown,
    signal?: unknown,
    onUpdate?: unknown,
    ctx?: { cwd: string },
  ) => Promise<unknown>;
}> = [];
registerDispatchTools({
  registerTool: (tool: (typeof tools)[number]) => tools.push(tool),
} as never);
for (const [name, params] of [
  ["dispatch_specialist", { role: "developer", prompt: "test", cwd: fx.main }],
  [
    "dispatch_parallel",
    {
      specs: [
        { role: "developer", prompt: "one", cwd: fx.main },
        { role: "developer", prompt: "two", cwd: fx.main },
      ],
    },
  ],
] as const) {
  let toolError = "";
  try {
    await tools
      .find((tool) => tool.name === name)
      ?.execute("t", params, undefined, undefined, { cwd: fx.main });
  } catch (error) {
    toolError = (error as Error).message;
  }
  assert(toolError.includes("protected main checkout"), `${name} refuses a root developer dispatch`);
}

const wrongCheckout = contextOf(fx.outside);
assert(
  (await rootDispatchCwdRefusal("developer", fx.main, gitAsk, process.env, wrongCheckout)) ===
    undefined,
  "mutant protecting the wrong checkout allows the old root dispatch",
);

removeGitConfigFixture(fx);
console.log(`\nexit ${exit}`);
process.exit(exit);
