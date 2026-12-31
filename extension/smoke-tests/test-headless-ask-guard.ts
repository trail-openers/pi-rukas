#!/usr/bin/env bun
/** Offline regressions for the ask child's read-only and no-secret boundary. */

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ASK_ROOT_ENV, askToolVerdict, registerAskGuard } from "../src/ask-guard.ts";
import { makeAssert } from "./headless-verb-harness.ts";

const { assert, state } = makeAssert();
const dir = await mkdtemp(path.join(os.tmpdir(), "headless-ask-guard-"));
const repo = path.join(dir, "repo");
await mkdir(repo, { recursive: true });
const readme = path.join(repo, "README.md");
await writeFile(readme, "# fixture\n");
const outside = path.join(dir, "outside");
await mkdir(outside);
const secret = path.join(outside, "credential");
await writeFile(secret, "not for the answer\n");

for (const command of [
  "oo git apply /tmp/ask.patch",
  "oo git config --global user.name pwned",
  "oo git push origin main",
  "cat /proc/self/environ",
]) {
  assert(
    askToolVerdict("bash", { command }, repo)?.block === true,
    `ask refuses shell command: ${command}`,
  );
}
assert(askToolVerdict("codemode", {}, repo)?.block === true, "ask refuses codemode");
assert(askToolVerdict("task", {}, repo)?.block === true, "ask refuses child spawning");
assert(askToolVerdict("todowrite", {}, repo)?.block === true, "ask refuses todo writes");
assert(
  askToolVerdict("mcp__codebase_memory__index_repository", {}, repo)?.block === true,
  "ask refuses mutable code-index tools",
);
assert(
  askToolVerdict("mcp__codebase_memory__search_code", {}, repo) === undefined,
  "ask keeps read-only code-index tools",
);
assert(askToolVerdict("write", { path: "x" }, repo)?.block === true, "ask refuses writes");
assert(askToolVerdict("read", { path: "README.md" }, repo) === undefined, "repo read is allowed");
assert(askToolVerdict("rg", { pattern: "fixture" }, repo) === undefined, "repo search is allowed");
assert(askToolVerdict("grep", { pattern: "fixture" }, repo) === undefined, "Pi grep is allowed");
assert(askToolVerdict("find", { pattern: "*.ts" }, repo) === undefined, "Pi find is allowed");
assert(askToolVerdict("list", { path: "." }, repo) === undefined, "repo listing is allowed");
assert(askToolVerdict("ls", { path: "." }, repo) === undefined, "Pi ls is allowed");
assert(askToolVerdict("read", { path: secret }, repo)?.block === true, "outside read is refused");
assert(askToolVerdict("read", { path: "../outside/credential" }, repo)?.block === true, "dot-dot read is refused");
assert(askToolVerdict("read", { path: "/proc/self/environ" }, repo)?.block === true, "process environment read is refused");
assert(askToolVerdict("rg", { path: outside }, repo)?.block === true, "outside search is refused");
assert(askToolVerdict("grep", { path: outside }, repo)?.block === true, "outside Pi grep is refused");
assert(askToolVerdict("find", { path: outside }, repo)?.block === true, "outside Pi find is refused");
assert(askToolVerdict("list", { path: outside }, repo)?.block === true, "outside listing is refused");
assert(askToolVerdict("ls", { path: outside }, repo)?.block === true, "outside Pi ls is refused");

await symlink(secret, path.join(repo, "escape"));
assert(askToolVerdict("read", { path: "escape" }, repo)?.block === true, "symlink escape is refused");

const handlers: Array<(event: { toolName: string; input: unknown }) => Promise<unknown>> = [];
const pi = {
  on: (event: string, handler: (event: { toolName: string; input: unknown }) => Promise<unknown>) => {
    if (event === "tool_call") handlers.push(handler);
  },
} as never;
registerAskGuard(pi, { env: { [ASK_ROOT_ENV]: repo }, cwd: repo });
assert(handlers.length === 1, "the child companion registers the ask guard");
const before = await readFile(readme, "utf8");
const blocked = await handlers[0]?.({ toolName: "bash", input: { command: "oo git apply /tmp/ask.patch" } });
assert(
  typeof blocked === "object" && blocked !== null && (blocked as { block?: boolean }).block === true,
  "the registered guard refuses oo git apply",
);
assert((await readFile(readme, "utf8")) === before, "the refused patch leaves the checkout unchanged");

await rm(dir, { recursive: true, force: true });
process.exit(state.exit);
