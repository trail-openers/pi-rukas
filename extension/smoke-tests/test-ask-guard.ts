#!/usr/bin/env bun
import assert from "node:assert/strict";
import path from "node:path";
import { registerAskReadOnlyGuard } from "../src/ask-guard.ts";
import { buildChildForgeEnv } from "../src/child-forge-env.ts";
import { askBashReadOnly } from "../src/ask-read-only-bash.ts";
import { ASK_READ_ONLY_ENV } from "../src/ask-read-only.ts";
import { codebaseMemoryProject } from "../src/reviewer-tree.ts";

for (const command of [
  "git -c core.fsmonitor=false status",
  "git -c core.fsmonitor=false diff --no-ext-diff --no-textconv -- src/example.ts",
  "git -c core.fsmonitor=false ls-files",
  "git -c core.fsmonitor=false blame README.md --no-ext-diff --no-textconv",
  "git -c core.fsmonitor=false submodule status",
  "git cat-file -p HEAD:README.md",
  "git log -3 --oneline --no-ext-diff --no-textconv",
  "git show HEAD:README.md --no-ext-diff --no-textconv",
  "git stash show -p --no-ext-diff --no-textconv",
  "git stash list --no-ext-diff --no-textconv",
  "git -c core.fsmonitor=false -C . status",
  "git branch -v",
  "git branch --color=always --list",
  "git branch --show-current",
  "git branch --list proof",
  "git branch --contains HEAD",
  "git remote get-url origin",
  "git remote show -n origin",
  "git config --get remote.origin.url",
  "cat README.md",
  "rg 'ask' extension/src",
  "find . -name '*.ts'",
  "vipune search ask",
  "oo git --no-pager branch --list proof",
  "timeout 10 git -c core.fsmonitor=false status",
  "command git -c core.fsmonitor=false status",
  "echo 'git branch proof'",
]) {
  assert.equal(askBashReadOnly(command), true, command);
}

for (const command of [
  "git status",
  "git diff --no-ext-diff --no-textconv",
  "git ls-files",
  "git log -1 -p",
  "git show -p HEAD",
  "git stash show -p",
  "git -c core.fsmonitor=true status",
  "git branch proof",
  "git branch -d proof",
  "git checkout -b proof",
  "git switch -c proof",
  "git apply change.patch",
  "git config --add user.name bad",
  "git config --get --ad user.name bad",
  "git remote get-url --del origin",
  "git remote show origin",
  "git symbolic-ref --del HEAD",
  "git diff --out=/tmp/diff.patch",
  "git cat-file --filters --path=file.txt HEAD:file.txt",
  "git remote add origin elsewhere",
  "git tag proof",
  "git worktree add /tmp/proof",
  "git clean -fd",
  "git reset --hard",
  "git push origin main",
  "git -c core.fsmonitor=false stash list -p",
  "git -c core.fsmonitor=false stash list -p --output=/tmp/ask-stash.patch",
  "git branch -v proof",
  "git branch -vv proof",
  "git branch --color proof",
  "git -C /tmp/other-repo cat-file -p HEAD:README.md",
  "oo git add .",
  "oo git commit -m x",
  "oo git push origin HEAD:main",
  "gh issue create -t bad -b bad",
  "find . -fprint0 /tmp/ask-owned",
  "find . -fls /tmp/ask-owned",
  "find . -exec git branch proof \\;",
  "sort --temporary-directory=/tmp README.md",
  "sort -T/tmp README.md",
  "sort -o README.md README.md",
  "sort --compress-program='touch owned' README.md",
  "uniq README.md /tmp/ask-owned",
  "tree -o listing.txt .",
  "file -C -m /tmp/ask-owned README.md",
  "rg --pre 'touch' x",
  "vipune search ask --db-path /tmp/other.db",
  "vipune doctor --fts --repair",
  "vipune add 'write'",
  "tee README.md",
  "cp README.md copy.md",
  "echo changed > README.md",
  'node -e \'require("fs").writeFileSync("x", "x")\'',
  "git -c alias.status='!sh' status",
  "git --exec-path=/tmp status",
  "printf -v PATH -- '/tmp/bin'; cat README.md",
  "command env LD_PRELOAD=/tmp/malicious.so cat README.md",
  "./git status",
  "/tmp/evil/git status",
]) {
  assert.equal(askBashReadOnly(command), false, command);
}

assert.equal(
  buildChildForgeEnv({ [ASK_READ_ONLY_ENV]: "1" }, "explore", "")[ASK_READ_ONLY_ENV],
  undefined,
  "an inherited ask marker does not restrict an ordinary explore child",
);

const handlers: Array<
  (event: { toolName: string; input: unknown }) => Promise<
    { block?: boolean; reason?: string } | undefined
  >
> = [];
const pi = {
  on(
    name: string,
    handler: (event: { toolName: string; input: unknown }) => Promise<
      { block?: boolean; reason?: string } | undefined
    >,
  ) {
    if (name === "tool_call") handlers.push(handler);
  },
  getAllTools: () => [
    { name: "mcp__example__read", annotations: { readOnlyHint: true } },
    { name: "mcp__example__write", annotations: { readOnlyHint: false } },
  ],
} as never;
const oldMarker = process.env[ASK_READ_ONLY_ENV];
const oldProtected = process.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS;
process.env[ASK_READ_ONLY_ENV] = "1";
registerAskReadOnlyGuard(pi);
assert.equal(handlers.length, 1);
async function blocked(toolName: string, input: unknown): Promise<boolean> {
  for (const handler of handlers) {
    const result = await handler({ toolName, input });
    if (result?.block) return true;
  }
  return false;
}
assert.equal(await blocked("bash", { command: "git status" }), true);
assert.equal(await blocked("bash", { command: "git -c core.fsmonitor=false status" }), false);
assert.equal(await blocked("bash", { command: "git apply change.patch" }), true);
assert.equal(await blocked("bash", { command: "oo git add ." }), true);
assert.equal(await blocked("bash", { command: "oo git push origin HEAD:main" }), true);
assert.equal(await blocked("bash", { command: "cat /tmp/ask-outside" }), true);
assert.equal(await blocked("bash", { command: "file -m../outside README.md" }), true);
assert.equal(await blocked("read", { path: "/tmp/ask-outside" }), true);
assert.equal(await blocked("read", { path: "README.md" }), false);
assert.equal(
  await blocked("webfetch", { url: "http://169.254.169.254/latest/meta-data/" }),
  true,
);
assert.equal(await blocked("write", { path: "README.md" }), true);
assert.equal(await blocked("dispatch_specialist", {}), true);
assert.equal(await blocked("codemode", {}), false);
assert.equal(await blocked("forge_read", { verb: "issue_view", number: 1 }), false);
assert.equal(await blocked("forge_read", { verb: "issue_create" }), true);
assert.equal(await blocked("mcp__example__read", {}), false);
assert.equal(await blocked("mcp__example__write", {}), true);
assert.equal(await blocked("mcp__codebase_memory__search_code", { pattern: "ask" }), false);
assert.equal(
  await blocked("mcp__codebase_memory__search_code", {
    pattern: "ask",
    project: "another-project",
  }),
  true,
);
assert.equal(
  await blocked("mcp__codebase_memory__search_code", {
    pattern: "ask",
    project: codebaseMemoryProject(process.cwd()),
  }),
  false,
);
assert.equal(await blocked("mcp__codebase_memory__index_repository", {}), true);
assert.equal(await blocked("mcp__codebase_memory__get_architecture", { path: "../outside" }), true);
assert.equal(await blocked("mcp__codebase_memory__check_index_coverage", { paths: ["../outside"] }), true);
assert.equal(await blocked("mcp__codebase_memory__check_index_coverage", { paths: [process.cwd()] }), false);
assert.equal(
  await blocked("mcp__codebase_memory__compare_graphs", {
    base_project: "another-project",
    target_project: codebaseMemoryProject(process.cwd()),
  }),
  true,
);
const operatorAuth = path.join(process.env.HOME ?? "/home", ".pi", "agent", "auth.json");
assert.equal(await blocked("bash", { command: `cat ${operatorAuth}` }), true);
const secret = path.join(process.cwd(), "credential-config", "hosts.yml");
process.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS = secret;
assert.equal(await blocked("bash", { command: `cat ${secret}` }), true);
assert.equal(await blocked("bash", { command: `git config --file=${secret} --list` }), true);
assert.equal(await blocked("bash", { command: "git config --get secret.key" }), true);
assert.equal(await blocked("bash", { command: "git config --includes --get secret.key" }), true);
assert.equal(
  await blocked("bash", { command: "git config --no-includes --get secret.key" }),
  false,
);
assert.equal(await blocked("rg", { pattern: "secret", path: path.dirname(secret) }), true);
assert.equal(await blocked("rg", { pattern: "secret", pre: "touch owned" }), true);
if (oldMarker === undefined) delete process.env[ASK_READ_ONLY_ENV];
else process.env[ASK_READ_ONLY_ENV] = oldMarker;
if (oldProtected === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_FORGE_PROTECTED_PATHS");
else process.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS = oldProtected;
console.log("ask tool guard: all groups passed");
