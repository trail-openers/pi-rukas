#!/usr/bin/env bun
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { askBashReadOnly } from "../src/ask-read-only-bash.ts";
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
  "git branch -v proof",
  "git branch -vv proof",
  "git branch --color proof",
  "git branch --column proof",
  "oo git branch -v proof",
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
  "git branch -v",
  "git branch -vv",
  "git branch --color=always --list",
  "git branch --column=always --list",
  "git status",
  'echo "git branch proof"',
]) {
  assert.equal(askGitBranchWrite(command), false, command);
}

const root = await mkdtemp(path.join(os.tmpdir(), "ask-read-only-"));
const childTmp = path.join(root, "child");
await mkdir(childTmp, { recursive: true });
const gitRepo = path.join(root, "git-repo");
await mkdir(gitRepo);
const git = (args: readonly string[]) =>
  execFileSync("git", [...args], { cwd: gitRepo, stdio: "ignore" });
git(["init"]);
git(["config", "user.name", "Ask Test"]);
git(["config", "user.email", "ask@example.invalid"]);
await writeFile(path.join(gitRepo, "README.md"), "before\n");
git(["add", "README.md"]);
git(["commit", "-m", "initial"]);
await writeFile(path.join(gitRepo, "README.md"), "after\n");
git(["stash", "push", "-m", "ask regression"]);
assert.match(
  execFileSync("git", ["stash", "list"], { cwd: gitRepo, encoding: "utf8" }),
  /ask regression/,
);
const stashOutput = path.join(root, "stash-output.patch");
assert.equal(
  askBashReadOnly(`git -c core.fsmonitor=false stash list -p --output=${stashOutput}`),
  false,
  "stash list log options cannot write a patch",
);
assert.equal(
  askBashReadOnly("git -c core.fsmonitor=false stash list --no-ext-diff --no-textconv"),
  true,
);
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
        PI_ENSEMBLE_ASK_READ_ONLY: "1",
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
  assert.equal(
    (await hook({ toolName: "bash", input: { command: "oo git add ." } }))?.block,
    true,
  );
  assert.equal(
    (await hook({ toolName: "bash", input: { command: "oo git push origin HEAD:main" } }))?.block,
    true,
  );
  assert.equal(
    await hook({ toolName: "bash", input: { command: "git -c core.fsmonitor=false status" } }),
    undefined,
  );
} finally {
  await rm(root, { recursive: true, force: true });
}

console.log("ask read-only policy: all groups passed");
