#!/usr/bin/env bun
import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ASK_READ_ONLY_ENV, registerAskReadOnlyGuard } from "../src/ask-read-only.ts";
import { codebaseMemoryProject } from "../src/reviewer-tree.ts";

type Handler = (event: { toolName: string; input: unknown }) => Promise<
  { block?: boolean } | undefined
>;
const handlers: Handler[] = [];
const pi = {
  on(name: string, handler: Handler) {
    if (name === "tool_call") handlers.push(handler);
  },
  getAllTools: () => [{ name: "mcp__example__read", annotations: { readOnlyHint: true } }],
} as unknown as ExtensionAPI;
const previous = process.env[ASK_READ_ONLY_ENV];
process.env[ASK_READ_ONLY_ENV] = "1";
registerAskReadOnlyGuard(pi);
assert.equal(handlers.length, 1);

async function call(toolName: string, input: unknown): Promise<boolean> {
  for (const handler of handlers) {
    const result = await handler({ toolName, input });
    if (result?.block) return true;
  }
  return false;
}

assert.equal(await call("bash", { command: "git status" }), true);
assert.equal(
  await call("bash", { command: "git -c core.fsmonitor=false status" }),
  false,
);
assert.equal(await call("bash", { command: "git branch proof" }), true);
assert.equal(await call("bash", { command: "gh issue create -t bad -b bad" }), true);
assert.equal(await call("read", { path: "README.md" }), false);
assert.equal(await call("rg", { pattern: "secret", path: "README.md" }), false);
assert.equal(await call("rg", { pattern: "secret", pre: "touch owned" }), true);
const previousProtected = process.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS;
process.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS = process.cwd();
const protectedRead = await call("rg", { pattern: "secret", path: "README.md" });
assert.equal(protectedRead, true);
assert.equal(
  await call("bash", { command: `cat ${process.cwd()}/secret` }),
  true,
  "bash cannot read a protected path",
);
assert.equal(
  await call("bash", { command: `git config --file=${process.cwd()}/secret --list` }),
  true,
  "bash cannot smuggle a protected path through --file=",
);
process.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS = "/home/operator/.config/gh/hosts.yml";
assert.equal(
  await call("bash", {
    command: `printf -v p -- '/home/operator/.config/'; printf -v q -- 'gh/hosts.yml'; cat "$p$q"`,
  }),
  true,
  "bash cannot assemble a protected path from shell variables",
);
assert.equal(
  await call("rg", { pattern: "secret", path: "/home/operator/.config" }),
  true,
  "rg cannot recursively read a parent of a protected file",
);
assert.equal(
  await call("rg", { pattern: "secret", path: "/home/operator/.config/*" }),
  true,
  "rg cannot use a glob to reach a protected file",
);
if (previousProtected === undefined) delete process.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS;
else process.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS = previousProtected;
assert.equal(await call("write", { path: "README.md" }), true);
assert.equal(await call("dispatch_specialist", {}), true);
assert.equal(await call("codemode", {}), false);
assert.equal(await call("forge_read", { verb: "issue_view", number: 1 }), false);
assert.equal(await call("mcp__example__read", {}), false);
assert.equal(await call("mcp__example__write", {}), true);
assert.equal(await call("mcp__codebase_memory__search_code", { pattern: "ask" }), false);
assert.equal(
  await call("mcp__codebase_memory__search_code", {
    pattern: "ask",
    project: "another-project",
  }),
  true,
);
assert.equal(
  await call("mcp__codebase_memory__search_code", {
    pattern: "ask",
    project: codebaseMemoryProject(process.cwd()),
  }),
  false,
);
assert.equal(
  await call("mcp__codebase_memory__query_graph", {
    project: codebaseMemoryProject(process.cwd()),
    query: "MATCH (n) RETURN n",
  }),
  false,
);
assert.equal(await call("mcp__codebase_memory__index_repository", {}), true);
assert.equal(await call("mcp__codebase_memory__get_architecture", { path: "../outside" }), true);

if (previous === undefined) delete process.env[ASK_READ_ONLY_ENV];
else process.env[ASK_READ_ONLY_ENV] = previous;
console.log("ask tool guard: all groups passed");
