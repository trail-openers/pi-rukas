#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { askGitBranchWrite } from "../src/ask-read-only.ts";
import { registerReviewerWriteGuard } from "../src/write-fence-reviewer.ts";

for (const command of [
  "git branch proof",
  "git branch 'proof'",
  'git branch "proof"',
  "git branch -d proof",
  "git branch -D proof",
  "git branch -m old new",
  "git branch --set-upstream-to origin/main proof",
  "oo git -C /repo branch proof",
  "oo git --no-pager branch proof",
  "git --no-pager checkout -b proof",
  "oo git checkout -b proof",
  "git -C /repo switch -c proof",
  "git --git-dir /repo checkout --orphan proof",
  "bash -c 'git branch \"proof\"'",
  "eval 'git branch proof'",
  "env -S 'git branch proof'",
]) {
  assert.equal(askGitBranchWrite(command), true, command);
}

for (const command of [
  "git branch",
  "git branch --show-current",
  "git branch --list",
  "git branch --list proof",
  "git branch --contains HEAD",
  "git --no-pager branch --list proof",
  "git branch --sort -count",
  "git status",
  'echo "git branch proof"',
]) {
  assert.equal(askGitBranchWrite(command), false, command);
}

const root = await mkdtemp(path.join(os.tmpdir(), "ask-read-only-"));
const childTmp = path.join(root, "child");
await mkdir(childTmp, { recursive: true });
try {
  const handlers: Array<(event: { toolName: string; input?: unknown }) => Promise<{ block?: boolean } | undefined>> = [];
  registerReviewerWriteGuard(
    {
      on: (event: string, handler: (event: { toolName: string; input?: unknown }) => Promise<{ block?: boolean } | undefined>) => {
        if (event === "tool_call") handlers.push(handler);
      },
      getAllTools: () => [
        { name: "mcp__files__read", annotations: { readOnlyHint: true } },
        { name: "mcp__files__write", annotations: { readOnlyHint: false } },
        { name: "mcp__codebase_memory__search_code" },
      ],
    } as never,
    {
      env: {
        PI_ENSEMBLE_ROLE: "explore",
        PI_ENSEMBLE_REVIEWER_UNISOLATED: "1",
        PI_ENSEMBLE_CHILD_TMP: childTmp,
      } as never,
      cwd: root,
    },
  );
  assert.equal(handlers.length, 1);
  const hook = handlers[0]!;
  assert.equal((await hook({ toolName: "mcp__files__write", input: {} }))?.block, true);
  assert.equal(await hook({ toolName: "mcp__files__read", input: {} }), undefined);
  assert.equal(await hook({ toolName: "mcp__codebase_memory__search_code", input: {} }), undefined);
  assert.equal((await hook({ toolName: "bash", input: { command: "git branch proof" } }))?.block, true);
  assert.equal(await hook({ toolName: "bash", input: { command: "git status" } }), undefined);
} finally {
  await rm(root, { recursive: true, force: true });
}

console.log("ask read-only policy: all groups passed");
